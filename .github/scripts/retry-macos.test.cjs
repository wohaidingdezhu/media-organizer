const {test} = require('node:test');
const assert = require('node:assert/strict');
const retry = require('./retry-macos.cjs');

const repo = {owner: 'sample', repo: 'media'};
const run = {id: 81, run_attempt: 1, conclusion: 'failure', path: '.github/workflows/tests.yml',
  head_repository: {full_name: 'sample/media'}, event: 'pull_request', pull_requests: [{number: 9}], head_sha: 'current'};
const mac = {name: 'test (macos-latest, 3.9)', conclusion: 'cancelled', steps: [], check_run_url: 'https://api.github.com/repos/sample/media/check-runs/91'};
const gate = {name: 'Dual-platform compatibility', conclusion: 'failure'};
const notes = [
  {message: 'The job was not acquired by Runner of type hosted even after multiple attempts'},
  {message: 'Due to capacity constraints, jobs targeting macOS arm64 runners may experience longer queue times.'},
];

async function simulate({event = {}, jobs = [mac, gate], total = jobs.length, annotations = notes,
  sha = 'current', state = 'open', latest = run} = {}) {
  const writes = [];
  const github = {
    request(route, params) {
      if (route === 'GET /repos/{owner}/{repo}/actions/runs/{run_id}/attempts/1/jobs') {
        return {data: {jobs, total_count: total}};
      }
      assert.equal(route, 'POST /repos/{owner}/{repo}/actions/runs/{run_id}/rerun-failed-jobs');
      writes.push(params);
    },
    rest: {
      checks: {listAnnotations({check_run_id}) {
        assert.equal(check_run_id, 91);
        return {data: annotations};
      }},
      pulls: {get: () => ({data: {state, head: {sha}}})},
      repos: {getBranch: () => ({data: {commit: {sha}}})},
      actions: {getWorkflowRun: () => ({data: latest})},
    },
  };
  await retry(github, repo, {...run, ...event});
  return writes;
}

test('one request for all unavailable macOS jobs on a current PR or main push', async () => {
  const jobs = [mac, {...mac, name: 'Desktop package (macos-latest)'}, {name: 'React and TypeScript', conclusion: 'success'}, gate];
  for (const event of [{}, {event: 'push', head_branch: 'main'}]) {
    assert.deepEqual(await simulate({event, jobs}), [{...repo, run_id: 81}]);
  }
});

test('never retry real failures, started jobs, missing evidence or incomplete results', async () => {
  for (const options of [
    {jobs: [mac, gate, {name: 'React and TypeScript', conclusion: 'failure'}]},
    {jobs: [mac, gate, {...mac, name: 'test (windows-latest, 3.9)'}]},
    {jobs: [gate, {...mac, steps: [{name: 'Checkout'}]}]},
    {jobs: [gate, {...mac, conclusion: 'failure'}]},
    {jobs: [gate]}, {jobs: [mac]}, {total: 3}, {annotations: []},
    {annotations: notes.slice(0, 1)}, {annotations: notes.slice(1)},
  ]) assert.deepEqual(await simulate(options), []);
});

test('skip forks, unrelated workflows, cancellations, outdated commits and repeat attempts', async () => {
  for (const event of [{head_repository: null}, {head_repository: {full_name: 'fork/media'}},
    {path: 'other.yml'}, {pull_requests: []}, {event: 'push', head_branch: 'dev'},
    {conclusion: 'cancelled'}, {run_attempt: 2}]) assert.deepEqual(await simulate({event}), []);
  for (const options of [{sha: 'updated'}, {state: 'closed'}, {latest: {...run, run_attempt: 2}},
    {latest: {...run, conclusion: null}}, {event: {event: 'push', head_branch: 'main'}, sha: 'updated'}]) {
    assert.deepEqual(await simulate(options), []);
  }
});
