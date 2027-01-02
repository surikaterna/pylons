import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { startChooser } from "../selection.ts";
import { CustomerSession, type Scope } from "../session.ts";
import { Providers } from "./provider.ts";
import { Chooser, CustomerDetails, type Lookup, projection } from "./views.tsx";

function container() {
  const node = document.createElement("div");
  document.body.append(node);
  return node;
}

type Owner = Awaited<ReturnType<CustomerSession["replace"]>>;

function mount(owner: Owner, lookup: Lookup) {
  const left = container();
  const right = container();
  const chooser = createRoot(left);
  const details = createRoot(right);
  const writeView = projection(owner.details);
  const readView = projection(owner.details);
  function display(read?: Lookup) {
    flushSync(() => details.render(<CustomerDetails source={readView} lookup={read} />));
  }
  flushSync(() => chooser.render(<Chooser source={writeView} select={owner.chooser.select} />));
  display(lookup);
  return {
    display,
    close() {
      chooser.unmount();
      details.unmount();
      left.remove();
      right.remove();
      if (writeView.size() || readView.size() || writeView.snapshot() || readView.snapshot()) throw Error("projection leaked");
    },
  };
}

class Trial {
  readonly providers = new Providers();
  session: CustomerSession | undefined;
  scope: Scope = { tenant: "A", incarnation: Symbol(), workspace: "orders", logicalOwner: "chooser", schema: 1 };
  owner: Owner | undefined;
  feed: ReturnType<typeof startChooser> | undefined;
  provider: Awaited<ReturnType<Providers["open"]>> | undefined;
  view: ReturnType<typeof mount> | undefined;

  disconnect() {
    this.view?.close();
    this.view = undefined;
    const counts = this.owner?.counts();
    if (counts && (counts.readers || counts.listeners || counts.acquired !== counts.returned)) throw Error("reader leaked");
  }

  connect() {
    if (!this.owner || !this.provider || this.view) throw Error("invalid reconnect");
    this.view = mount(this.owner, this.provider.lookup);
  }

  async replaceProvider() {
    this.view?.display();
    await this.provider?.close();
    this.provider = await this.providers.open();
    this.view?.display(this.provider.lookup);
  }

  async retire(reset: boolean) {
    this.disconnect();
    const previous = this.owner;
    if (reset) {
      this.session?.close();
      this.session = undefined;
    }
    this.feed?.dispose();
    this.owner = undefined;
    await this.feed?.finishRetirement();
    this.feed = undefined;
    if (reset && previous && !(await previous.details().next()).done) throw Error("owner still live");
    await this.provider?.close();
    this.provider = undefined;
  }

  async restart(tenant?: string, mode?: "Feed" | "Session") {
    await this.retire(mode !== undefined);
    if (tenant) this.scope = { ...this.scope, tenant, incarnation: Symbol() };
    if (mode === "Session") this.session = new CustomerSession();
    if (this.session) this.owner = await this.session.replace(this.scope);
    else {
      this.feed = startChooser();
      this.owner = this.feed;
    }
    this.provider = await this.providers.open();
  }

  async shutdown() {
    await this.retire(true);
    // Let held lookups resume only after the router has lost authority.
    await this.providers.drain();
  }
}

const trial = new Trial();
const { providers } = trial;
const status = container();
status.id = "status";
const controls = container();
const updates: (() => void)[] = [];
function refreshControls() {
  for (const update of updates) update();
}

function command(name: string, run: () => void | Promise<void>, enabled = () => true) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = name;
  updates.push(() => {
    const disabled = !enabled();
    if (button.disabled !== disabled) button.disabled = disabled;
  });
  button.onclick = async () => {
    if (controls.inert || !controls.isConnected || !enabled()) return;
    controls.inert = true;
    try {
      status.textContent = "";
      await run();
      status.textContent = name;
      if (name === "Shutdown") {
        controls.remove();
        cancelAnimationFrame(frame);
        inspect();
      }
    } finally {
      if (controls.isConnected) {
        controls.inert = false;
        refreshControls();
      }
    }
  };
  controls.append(button);
}

command("Feed", () => trial.restart(undefined, "Feed"));
command("Session", () => trial.restart(undefined, "Session"));
const ready = () => !!trial.owner && !!trial.provider;
command(
  "Connect",
  () => trial.connect(),
  () => ready() && !trial.view,
);
command(
  "Unmount",
  () => trial.disconnect(),
  () => !!trial.view,
);
command("Restart", () => trial.restart(), ready);
for (const tenant of ["B", "A"]) {
  command(
    `Tenant ${tenant}`,
    () => trial.restart(tenant),
    () => ready() && trial.scope.tenant !== tenant,
  );
}
command(
  "Hold",
  () => providers.hold(),
  () => ready() && !providers.holding,
);
command(
  "Release",
  () => providers.release(),
  () => !!providers.waiting,
);
command("Replace provider", () => trial.replaceProvider(), ready);
command("Shutdown", () => trial.shutdown());

const report = container();
let frame: number;
function inspect() {
  if (!controls.inert) refreshControls();
  const counts = trial.owner?.counts();
  report.textContent = JSON.stringify({
    readers: counts?.readers ?? 0,
    listeners: counts?.listeners ?? 0,
    acquired: counts?.acquired ?? 0,
    active: providers.active,
    starts: providers.starts,
    calls: providers.calls,
    pending: providers.pending,
    waiting: !!providers.waiting,
    fenced: providers.fenced,
  });
  if (controls.isConnected) frame = requestAnimationFrame(inspect);
}
report.id = "resources";
inspect();
