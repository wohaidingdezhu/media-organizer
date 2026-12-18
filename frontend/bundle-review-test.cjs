// 用真实控制器和 JSX 验证慢响应、关闭与重试。workspace-test.cjs 另外验证完整页面的事件和筛选。
const {loadView, mountTestView} = require('./view-test-dom.cjs');
const {managementItemsFor} = require('../management_browse.js');
const {createBundleReview} = loadView('bundle-review-controller.js');
const {BundleReview} = loadView('bundle-review.jsx');

module.exports = function setupReview(scope, createElement, register) {
  const dialog = scope.$('bundle-review-dialog');
  const view = mountTestView(dialog, createElement, props => props.state && BundleReview(props));

  function registerTree(node) {
    if (node.id) register(node);
    node.children.forEach(registerTree);
  }

  const review = createBundleReview(dialog, {
    snapshot: () => ({report: scope.data, mediaIds: scope.mediaIds, handledTrash: scope.handledTrash,
      saving: scope.saving, operating: scope.operating}),
    lookup: managementItemsFor,
    readAudit: path => scope.api(path),
    readPlan: () => scope.request(),
    setBusy: value => { scope.saving = value; },
    apply(report, items, kind) {
      scope.data = report;
      scope.selected = new Set(items.map(item => item.id));
      scope.selectionKind = kind;
    },
  }, (state, actions) => {
    view.dispose();
    view.render({state, actions, names: scope.names, formatSize: scope.fileSize});
    registerTree(dialog);
  });
  scope.openBundleReview = review.open;
  scope.syncBundleReviewControls = review.refresh;
};
