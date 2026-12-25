// 分组清理只向共用确认弹窗传入本组副本，不拿主清单的跨页勾选暂存。
const duplicatePanel = {current: null};
let renderDuplicateReview;
function renderDuplicateGroups() {
  renderDuplicateReview?.({busy: saving || operating, available: mediaAvailable, ids: mediaIds, handled: handledTrash, photos, opening:new Map(mediaOpenPending)});
}
function openDuplicatePanel() {
  duplicatePanel.current?.();
}
renderDuplicateReview = mountDuplicateReview($('duplicate-section'), {
  openPanel: duplicatePanel,
  load: () => api('api/duplicates'),
  formatSize: fileSize,
  compare: items => viewPictures(items),
  openMedia: (item, action) => openMedia(item, action),
  trash: item => previewTrashItem(item),
  async preview(kept, copies) {
    if (saving || operating) return;
    const members = [kept, ...copies];
    if (!mediaAvailable || !copies.length || copies.length > 200 ||
        new Set(members.map(item => item.id)).size !== members.length ||
        members.some(item => !item.id || mediaIds[item.path] !== item.id || handledTrash.has(item.path))) {
      throw Error('本组文件已变化或不可用，请重新核对保留项和副本。');
    }
    const ids = copies.map(item => item.id);
    const result = await previewOperation('trash', false, false, false, ids, kept);
    if (result?.error) throw Error(result.error);
  },
});
renderDuplicateGroups();
$('duplicate-open').onclick = openDuplicatePanel;
