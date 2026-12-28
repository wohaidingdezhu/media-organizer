// 只有 GitHub 明确报告 macOS 机器不足，且所有失败任务都还没执行时才重试。
const unavailable = 'The job was not acquired by Runner of type hosted even after multiple attempts';
const capacity = 'Due to capacity constraints, jobs targeting macOS arm64 runners may experience longer queue times.';

module.exports = async function retry(github, repo, run) {
  if (run.run_attempt !== 1 || run.conclusion !== 'failure' || run.path !== '.github/workflows/tests.yml' ||
      run.head_repository?.full_name !== repo.owner + '/' + repo.repo) return 'Ineligible workflow run';

  const params = {...repo, run_id: run.id};
  const {data: {jobs, total_count}} = await github.request(
    'GET /repos/{owner}/{repo}/actions/runs/{run_id}/attempts/1/jobs', {...params, per_page: 100});
  if (jobs.length !== total_count || !jobs.some(job =>
    job.name === 'Dual-platform compatibility' && job.conclusion === 'failure')) return 'Missing job results';

  const failed = jobs.filter(job => job.name !== 'Dual-platform compatibility' && job.conclusion !== 'success');
  if (!failed.length) return 'No failed platform job';
  for (const job of failed) {
    if (job.conclusion !== 'cancelled' || job.steps?.length !== 0 ||
        !/^(Desktop package \(macos-latest\)|test \(macos-latest, 3\.(9|12|14)\))$/.test(job.name)) {
      return 'Not a macOS scheduling failure';
    }
    const check = job.check_run_url?.match(/\/check-runs\/(\d+)$/);
    if (!check) return 'Missing check run';
    const {data} = await github.rest.checks.listAnnotations({...repo, check_run_id: Number(check[1])});
    const messages = new Set(data.map(note => note.message));
    if (!messages.has(unavailable) || !messages.has(capacity)) return 'No capacity confirmation';
  }

  // 用户可能已推送了新提交、关闭 PR 或手动重试。
  if (run.event === 'pull_request' && run.pull_requests?.length === 1) {
    const {data: pr} = await github.rest.pulls.get({...repo, pull_number: run.pull_requests[0].number});
    if (pr.state !== 'open' || pr.head.sha !== run.head_sha) return 'Outdated pull request';
  } else if (run.event === 'push' && run.head_branch === 'main') {
    const {data: branch} = await github.rest.repos.getBranch({...repo, branch: 'main'});
    if (branch.commit.sha !== run.head_sha) return 'Outdated push';
  } else {
    return 'Unrecognized source';
  }
  const {data: latest} = await github.rest.actions.getWorkflowRun(params);
  if (latest.run_attempt !== 1 || latest.conclusion !== 'failure') return 'Run already changed';
  await github.request('POST /repos/{owner}/{repo}/actions/runs/{run_id}/rerun-failed-jobs', params);
  return 'Requested one retry of failed jobs for run ' + run.id;
};
