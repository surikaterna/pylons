import { startChooser } from "./selection.ts";
import { barrier, check, clean, expectSelection } from "./verification.ts";

async function setupRace() {
  const setup = barrier();
  const workspace = startChooser({ setup: setup.hold });
  const feed = workspace.details();
  const first = feed.next();
  await setup.entered;
  check(workspace.counts().listeners === 0, "attached before setup");
  workspace.chooser.select(2);
  setup.release();
  await expectSelection(first, 2, 1);
  await feed.return();
  clean(workspace, 1);
}

async function sampleRace() {
  const sample = barrier();
  const workspace = startChooser({ sample: sample.hold });
  const feed = workspace.details();
  const first = feed.next();
  await sample.entered;
  check(workspace.counts().listeners === 1, "sampled before attach");
  workspace.chooser.select(2);
  sample.release();
  await expectSelection(first, 1, 0);
  await expectSelection(feed.next(), 2, 1);
  workspace.dispose();
  clean(workspace, 1);
}

async function failedSampleAndCleanup() {
  const sample = Error("sample failed");
  const cleanup = Error("detach failed");
  const workspace = startChooser({
    async sample() {
      throw sample;
    },
    returned() {
      throw cleanup;
    },
  });
  const feed = workspace.details();
  // Only handle the public pull; Bun must fail the run for any detached rejection.
  const error = await feed.next().catch((reason: unknown) => reason);
  if (!(error instanceof AggregateError)) throw Error("missing read failures");
  check(error.errors.length === 2 && error.errors[0] === sample && error.errors[1] === cleanup, "lost failure");
  check((await feed.next()).done === true, "failed reader reopened");
  await feed.return();
  workspace.dispose();
  clean(workspace, 1);
}

async function independentReaders() {
  let samples = 0;
  const workspace = startChooser({
    async sample() {
      samples++;
    },
  });
  const { chooser } = workspace;
  const fast = workspace.details();
  const slow = workspace.details();
  await expectSelection(fast.next(), 1, 0);
  const initial = await expectSelection(slow.next(), 1, 0);
  check(workspace.counts().listeners === 2, "expected independent listeners");
  const pending = fast.next();
  chooser.setFilter("Ada");
  check(chooser.filter === "Ada", "local filter");
  const rejected = await fast.next().catch((error: unknown) => error);
  check(rejected instanceof Error && rejected.message === "concurrent pull", "second pull should reject");
  check(samples === 2, "filter change triggered selection sample");
  chooser.select(2);
  await expectSelection(pending, 2, 1);
  chooser.select(1);
  await expectSelection(fast.next(), 1, 2);
  chooser.select(2);
  await expectSelection(slow.next(), 2, 3);
  check(initial.customerId === 1 && initial.revision === 0, "prior snapshot changed");
  await slow.return();
  await slow.return();
  check(workspace.counts().listeners === 1, "sibling detached");
  await expectSelection(fast.next(), 2, 3);
  const last = fast.next();
  await fast.return();
  check((await last).done === true, "return left pending pull");
  clean(workspace, 2);
}

async function lateAcquisition(dispose: boolean) {
  const setup = barrier();
  const returned = Promise.withResolvers<void>();
  const workspace = startChooser({ setup: setup.hold, returned: returned.resolve });
  const feed = workspace.details();
  const pending = feed.next();
  await setup.entered;
  if (dispose) workspace.dispose();
  else await feed.return();
  check((await pending).done === true, "early close waited for setup");
  clean(workspace, 0);
  setup.release();
  await returned.promise;
  await feed.return();
  workspace.dispose();
  check((await feed.next()).done === true, "late acquisition reopened");
  clean(workspace, 1);
}

async function closeDuringSetup(dispose: boolean) {
  const returned = Promise.withResolvers<void>();
  const workspace = startChooser({
    async setup() {
      if (dispose) workspace.dispose();
      else await feed.return();
    },
    returned: returned.resolve,
  });
  const feed = workspace.details();
  const first = feed.next();
  check((await first).done === true, "reentrant close did not complete first pull");
  await returned.promise;
  check((await feed.next()).done === true, "reentrant close reopened");
  clean(workspace, 1);
}

async function restart() {
  const sample = barrier();
  const old = startChooser({ sample: sample.hold });
  old.chooser.select(2);
  old.chooser.setFilter("Ada");
  const feed = old.details();
  const pending = feed.next();
  await sample.entered;
  old.dispose();
  old.dispose();
  check((await pending).done === true, "dispose waited for sample");
  clean(old, 1);
  sample.release();
  const fresh = startChooser();
  check(fresh.chooser.filter === "", "filter survived owner");
  check((await feed.next()).done === true && (await old.details().next()).done === true, "implicit reconnect");
  clean(old, 1);
  clean(fresh, 0);
  await expectSelection(fresh.details().next(), 1, 0);
  fresh.dispose();
  clean(fresh, 1);
}

await setupRace();
await sampleRace();
await failedSampleAndCleanup();
await independentReaders();
await lateAcquisition(false);
await lateAcquisition(true);
await closeDuringSetup(false);
await closeDuringSetup(true);
await restart();
