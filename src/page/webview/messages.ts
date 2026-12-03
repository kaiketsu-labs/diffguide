/** Handles messages from the extension. */
import type { FileDiff } from '../../core/unifiedDiff.js';
import { uiScale } from '../designTokens.js';
import type { ExtensionMessage } from '../protocol.js';
import { agentForm, agentMessageSent, followAgentPanel } from './claude/panel.js';
import { edits } from './conversation/comment.js';
import { renderedPreviews } from './conversation/mentions.js';
import { commentAsks, renderConversation } from './conversation/timeline.js';
import { $, el } from './dom.js';
import { applyColors, dropColors } from './files/colors.js';
import { openFolders } from './files/nav.js';
import { forgetPreviews, medias, previews } from './files/preview.js';
import { isLarge, renderFiles } from './files/render.js';
import { openFind } from './find.js';
import { contextLines, jump } from './files/table.js';
import { connectFailed, renderConnectMenu } from './header/connect.js';
import { pushEnded } from './header/actions.js';
import { closeMergeMenu } from './header/merge.js';
import { closeTitleForm } from './header/pullRequest.js';
import { notifyHeader } from './header/store.js';
import { closeDismissForm, renderBaseMenu } from './header/reviewers.js';
import { closeMenu, redrawMenus } from './Menu.js';
import { closeReviewForm } from './review/finish.js';
import { peeks, probes, renderPeek, showLink } from './peek.js';
import { render, revealGroup, revealStep } from './render.js';
import { closedFiles, collapsed, guided, prefs, publishing, received, replies, save, setPageKey, ui } from './state.js';
import { hopIntoAvatar, setBusy, setStale, showNotice } from './status.js';
import { renderNavThreads } from './threads/list.js';
import { allThreads, redrawThread } from './threads/model.js';
import { batch, renderBatch } from './threads/suggestions.js';
import { commitDiffs, renderCommitThreads, restoreComment, sending } from './threads/threadBox.js';
import type { LiveLog } from './types.js';

/** Forms showing their Preview tab, and GitHub's rendering of the text each last previewed. */
export const previewTabs = new Set<string>();
export const loading = new Set<string>();

/** Paths whose diff differs from the one shown, or undefined when the file list or what it shows changed and every file needs drawing. */
function changedFiles(next: readonly FileDiff[], shownAs: string): string[] | undefined {
  const shown = received.files;
  if (prefs.view !== 'code' || guided() || shown === undefined || shownAs !== JSON.stringify([received.diffRange, prefs.whitespace, received.atHead])
    || shown.length !== next.length || next.some((file, index) => shown[index]?.path !== file.path)) return undefined;
  return next.filter((file, index) => JSON.stringify(file) !== JSON.stringify(shown[index])).map((file) => file.path);
}

function liveLogs(): LiveLog[] {
  return [...document.querySelectorAll<HTMLElement>('.claude-live[data-thread]')].flatMap((log) => {
    const orb = log.querySelector('.orb');
    const thread = received.current?.threads.find((candidate) => candidate.id === log.dataset.thread);
    return orb && thread ? [{ threadId: thread.id, messages: thread.messages.length, log, at: log.getBoundingClientRect(), orb: orb.getBoundingClientRect() }] : [];
  });
}

/** Files that came before GitHub's Viewed marks, drawn once the state has them so files do not tick or hide after they show. */
let heldFiles: ExtensionMessage | undefined;

export function onExtensionMessage(data: ExtensionMessage): void {
  if (data.files && !data.state && received.current?.reviewedPending) { heldFiles = data; return; }
  const live = data.state ? liveLogs() : [];
  if (data.state) render(data.state);
  for (const log of live) void hopIntoAvatar(log);
  const shownAs = JSON.stringify([received.diffRange, prefs.whitespace, received.atHead]);
  if (data.selection) { received.diffRange = data.selection.range; prefs.whitespace = data.selection.whitespace; received.atHead = data.atHead !== false; save(); }
  if (data.icons) received.fileIcons = data.icons;
  if (data.repositoryFiles) received.repositoryFiles = data.repositoryFiles;
  if (data.files) {
    dropColors();
    setStale(false);
    const changed = changedFiles(data.files, shownAs);
    const before = new Map(received.files?.map((file) => [file.path, JSON.stringify(file)]));
    const edited = data.files.filter((file) => before.has(file.path) && before.get(file.path) !== JSON.stringify(file)).map((file) => file.path);
    for (const path of edited) { loading.delete('preview:' + path); loading.delete('media:' + path); }
    forgetPreviews(edited);
    received.files = data.files;
    for (const file of received.files) if (!collapsed.has(file.path) && (file.generated || isLarge(file))) collapsed.set(file.path, true);
    if (changed === undefined) { received.guide = undefined; contextLines.clear(); loading.clear(); renderFiles(); }
    else {
      if (changed.length) received.guide = undefined;
      for (const path of changed) { contextLines.delete(path); loading.delete(path); }
      renderFiles(changed);
    }
    renderNavThreads();
  }
  if (data.colors) {
    const byPath = new Map(data.colors.map((file) => [file.path, file]));
    if (heldFiles?.files) heldFiles = { ...heldFiles, files: heldFiles.files.map((file) => byPath.get(file.path) ?? file) };
    else applyColors(data.colors);
  }
  if (data.markdown) {
    const entry = renderedPreviews.get(data.markdown.form);
    if (entry) renderedPreviews.set(data.markdown.form, { text: entry.text, html: data.markdown.html });
    const box = document.querySelector<HTMLElement>('[data-preview="' + CSS.escape(data.markdown.form) + '"]');
    if (box && entry) box.innerHTML = data.markdown.html || '<span class="muted">Nothing to preview.</span>';
  }
  if (data.commitDiff) {
    const { oid } = data.commitDiff;
    commitDiffs.set(oid, 'files' in data.commitDiff ? data.commitDiff.files : { error: data.commitDiff.error });
    renderCommitThreads(oid);
  }
  if (data.preview) { previews.set(data.preview.path, data.preview); loading.delete('preview:' + data.preview.path); renderFiles([data.preview.path]); }
  if (data.media) { medias.set(data.media.path, data.media); loading.delete('media:' + data.media.path); renderFiles([data.media.path]); }
  if (data.context) { contextLines.set(data.context.path, data.context.lines); loading.delete(data.context.path); renderFiles([data.context.path]); }
  if (data.definition) { peeks.length = ui.peekAt + 1; peeks.push(data.definition); ui.peekAt = peeks.length - 1; renderPeek(); }
  if (data.probe) { probes.set(data.probe.id, data.probe.found); showLink(); }
  if (data.find && $('find-box').hidden) openFind();
  if (data.fontSize !== undefined) document.body.style.setProperty('--ui-scale', String(uiScale(data.fontSize)));
  if (data.agentPanelOpen !== undefined) followAgentPanel(data.agentPanelOpen);
  if (data.revealStep) revealStep(data.revealStep);
  if (data.revealGroup) revealGroup(data.revealGroup);
  if (data.revealThread) {
    const thread = allThreads().find((each) => each.id === data.revealThread);
    if (thread) jump(thread);
  }
  if (data.reveal && received.files) {
    prefs.view = 'code';
    prefs.order = 'files';
    closedFiles.delete(data.reveal);
    collapsed.set(data.reveal, false);
    openFolders(data.reveal);
    save();
    renderFiles();
    document.querySelector('[data-path="' + CSS.escape(data.reveal) + '"]')?.scrollIntoView({ block: 'start' });
  }
  if (data.filesError) $('files').replaceChildren(el('p', 'bad', 'Could not read the changes: ' + data.filesError));
  if (data.restored) restoreComment(data.restored);
  if (data.notice) showNotice(data.notice);
  if (data.error) {
    loading.clear();
    pushEnded(false);
    $('error').textContent = data.error;
    if (data.form && sending.delete(data.form)) { renderFiles(); if (received.current) renderConversation(received.current, true); }
    if (data.form === agentForm) notifyHeader();
  }
  if (data.drafted) {
    const { thread: id, text, github } = data.drafted;
    sending.delete('draft:' + id);
    if (github) {
      replies.set(id, text);
      previewTabs.delete('reply:' + id);
      ui.focusNext = 'reply:' + id;
    } else {
      replies.delete(id);
      publishing.set(id, text);
      ui.focusNext = 'publish:' + id;
    }
    save();
    const thread = allThreads().find((each) => each.id === id);
    if (thread) redrawThread(thread);
  }
  if (data.done === 'review') { $<HTMLTextAreaElement>('review').value = ''; closeReviewForm(); }
  if (data.done === 'merge') closeMergeMenu();
  if (data.done === agentForm) agentMessageSent();
  if (data.done === 'push') pushEnded(true);
  if (data.done === 'title') closeTitleForm();
  if (data.done === 'dismiss') closeDismissForm();
  if (data.done === 'suggestions') { batch.clear(); renderBatch(); }
  if (data.done === 'conversation') {
    sending.delete('conversation');
    prefs.conversationDraft = '';
    previewTabs.delete('conversation');
    save();
    if (received.current) renderConversation(received.current, true);
  }
  if (data.done?.startsWith('edit:')) {
    const id = data.done.slice(5);
    sending.delete(data.done);
    edits.delete(id);
    previewTabs.delete(data.done);
    if (received.current) renderConversation(received.current, true);
    renderFiles([allThreads().find((thread) => thread.messages.some((entry) => 'id' in entry && entry.id === id))?.path]);
  }
  if (data.done === 'link') closeMenu('page-menu-button');
  if (data.done === 'body') { ui.editingBody = false; if (received.current) render(received.current); }
  if (data.done === 'file-composer') {
    sending.delete('file-composer');
    const path = prefs.fileComposer?.path;
    prefs.fileComposer = undefined;
    save();
    renderFiles([path]);
  }
  if (data.done === 'composer') {
    sending.delete('composer');
    const path = prefs.composer?.path;
    prefs.composer = undefined;
    save();
    renderFiles([path]);
  }
  if (data.done?.startsWith('publish:')) {
    const id = data.done.slice(8);
    sending.delete(data.done);
    publishing.delete(id);
    previewTabs.delete(data.done);
    save();
    redrawThread(allThreads().find((thread) => thread.id === id));
  }
  if (data.done?.startsWith('reply:')) {
    const id = data.done.slice(6);
    sending.delete(data.done);
    replies.delete(id);
    save();
    redrawThread(allThreads().find((thread) => thread.id === id));
  }
  if (data.done?.startsWith('comment-ask:')) {
    sending.delete(data.done);
    commentAsks.delete(data.done.slice('comment-ask:'.length));
    if (received.current) renderConversation(received.current, true);
  }
  if (data.branches) { ui.baseBranches = data.branches; renderBaseMenu(); }
  if (data.conversations || data.conversationsError !== undefined) { received.conversations = data.conversations ?? data.conversationsError; renderConnectMenu(); }
  if (data.runningReady && received.connectView === 'preparing') { received.connectView = 'running'; renderConnectMenu(); }
  if (data.error !== undefined) connectFailed();
  if (data.branchesError !== undefined) { ui.baseBranches = data.branchesError; renderBaseMenu(); }
  if (data.pickerOptions) { ui.pickerOptions = data.pickerOptions; ui.pickerError = undefined; redrawMenus(); }
  if (data.pickerError !== undefined) { ui.pickerError = data.pickerError; redrawMenus(); }
  if (data.idle) setBusy(false);
  if (data.stale) setStale(true);
  if (data.pageKey !== undefined) setPageKey(data.pageKey);
  if (data.refreshed) $('page-menu-button').classList.remove('busy');
  if (heldFiles && data.state && !data.state.reviewedPending) {
    const held = heldFiles;
    heldFiles = undefined;
    onExtensionMessage(held);
  }
}
