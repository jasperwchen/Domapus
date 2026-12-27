import { test } from "node:test";
import assert from "node:assert/strict";
import { problems } from "./check-workflows.mjs";

const step = (run) => `jobs:\n  build:\n    steps:\n      - name: Say\n        run: ${run}\n`;

test("a workflow GitHub would silently ignore is refused", () => {
  assert.deepEqual(problems(step("echo ok")), []);
  assert.match(problems(step("echo a: b: c"))[0], /line 5/);
  assert.match(problems("on: push\n")[0], /no 'jobs'/);
});

test("caller text inside run: is refused", () => {
  assert.match(problems(step('echo "${{ inputs.reason }}"'))[0], /job 'build', Say/);
  assert.match(problems(step('echo "${{ toJSON(github.event.number) }}"'))[0], /env:/);
  assert.deepEqual(problems(step('echo "$REASON"')), []);
});
