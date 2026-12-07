import { expect, spyOn, test } from "bun:test";
import slug from "../../examples/host-plugin-quickstart/author/slugify-title/package.json" with { type: "json" };
import titleCase from "../../examples/host-plugin-quickstart/author/title-case/package.json" with { type: "json" };
import owner from "../../examples/host-plugin-quickstart/author/title-tools/package.json" with { type: "json" };
import { createEditorHost } from "../../examples/host-plugin-quickstart/editor-host.js";
import { EditorSession } from "../../examples/host-plugin-quickstart/editor-session.js";
import { localSession } from "../../examples/host-plugin-quickstart/fixture-context.js";
import { catalogReadTimeout, grantLifetime } from "../../examples/host-plugin-quickstart/grant.js";
import initial from "../../examples/host-plugin-quickstart/install/operator.json" with { type: "json" };
import withBoth from "../../examples/host-plugin-quickstart/install-with-title-case/operator.json" with { type: "json" };
import type { PresentedAction } from "../../examples/host-plugin-quickstart/title-actions.js";

type Catalog = { packages: readonly unknown[]; operator: unknown; expiresAt?: number };
const slugOnly = { packages: [owner, slug], operator: initial };
const both = { packages: [owner, slug, titleCase], operator: withBoth };

function remap(target: string, expose: string): Catalog {
  const approvals = withBoth.approvals.map((approval) => ({
    ...approval,
    releases: approval.definition.pluginId === target ? approval.releases.map((release) => ({ ...release, expose })) : approval.releases,
  }));
  return { ...both, operator: { ...withBoth, approvals } };
}

function editorAt(origin: string) {
  const notices: string[] = [];
  const host = createEditorHost(origin, (note) => notices.push(note));
  const publications: { labels: string[]; status: string }[] = [];
  let actions: readonly PresentedAction[] = [];
  const session = new EditorSession(
    localSession(() => "local-editor"),
    {
      loads() {},
      note(note) {
        notices.push(note);
      },
      publish(next, status) {
        actions = next;
        publications.push({ labels: next.map(({ label }) => label), status });
      },
      result() {},
    },
    host,
  );
  return { host, session, notices, publications, actions: () => actions };
}

async function withCatalog(run: (fixture: ReturnType<typeof editorAt>, set: (catalog: Catalog | null) => void, origin: string) => Promise<void>) {
  let catalog: Catalog | null = slugOnly;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      if (new URL(request.url).pathname !== "/catalog.json" || !catalog) return new Response(null, { status: 503 });
      return Response.json({ expiresAt: Date.now() + 30_000, ...catalog });
    },
  });
  const origin = server.url.origin;
  const fixture = editorAt(origin);
  try {
    await run(
      fixture,
      (next) => {
        catalog = next;
      },
      origin,
    );
  } finally {
    fixture.session.close();
    await server.stop(true);
  }
}

function holdDigest() {
  const digest = crypto.subtle.digest.bind(crypto.subtle);
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const spy = spyOn(crypto.subtle, "digest").mockImplementation(async (algorithm, bytes) => {
    if (new TextDecoder().decode(bytes).startsWith('{"definitions":')) {
      spy.mockRestore();
      started.resolve();
      await release.promise;
    }
    return digest(algorithm, bytes);
  });
  return { started: started.promise, release: release.resolve, restore: () => spy.mockRestore() };
}

async function atGrantDecision(start: number, refresh: () => Promise<void>, sample: () => number) {
  const clock = spyOn(Date, "now").mockReturnValue(start);
  const gate = holdDigest();
  try {
    const pending = refresh();
    await Promise.race([
      gate.started,
      pending.then(() => {
        throw new Error("Refresh ended before the catalog digest gate");
      }),
    ]);
    clock.mockImplementation(() => {
      // Only count synchronous reads of the decision, not Core's later async clock work.
      queueMicrotask(() => clock.mockReturnValue(start));
      return sample();
    });
    gate.release();
    await pending;
  } finally {
    gate.release();
    gate.restore();
    clock.mockRestore();
  }
}

test.each(["revoke", "newer refresh"] as const)("clock reentry via %s prevents stale Core admission", async (event) => {
  await withCatalog(async ({ session, host, publications, actions }, set) => {
    await session.refresh();
    let remaining = host.runtime.snapshots();
    let reentered = false;
    let newer: Promise<void> | undefined;
    const start = Date.now();
    set(remap(titleCase.name, "./old"));
    await atGrantDecision(
      start,
      () => session.refresh(),
      () => {
        if (reentered) return start;
        reentered = true;
        if (event === "revoke") {
          session.revoke();
          remaining = host.runtime.snapshots();
        } else {
          set(null);
          newer = session.refresh();
        }
        return start;
      },
    );
    await newer;
    expect(reentered).toBe(true);
    expect(publications).toHaveLength(2);
    expect(publications.at(-1)?.status).toStartWith(event === "revoke" ? "Title action access revoked" : "Could not refresh");
    if (event === "revoke") expect(remaining.every(({ state }) => state === "denied")).toBe(true);
    expect(host.runtime.snapshots()).toEqual(remaining);
    set(both);
    await session.refresh();
    expect(actions()).toHaveLength(2);
  });
});

test.each([
  { name: "valid just before the read deadline", elapsed: catalogReadTimeout - 1, expiry: catalogReadTimeout + 10, valid: true },
  { name: "at the read deadline", elapsed: catalogReadTimeout, expiry: catalogReadTimeout + 10, valid: false },
  { name: "at grant expiry", elapsed: 1, expiry: 1, valid: false },
  { name: "at the maximum grant window", elapsed: 1, expiry: grantLifetime + 1, valid: true },
  { name: "beyond the maximum grant window", elapsed: 1, expiry: grantLifetime + 2, valid: false },
])("grant uses one acceptance sample: $name", async ({ elapsed, expiry, valid }) => {
  await withCatalog(async ({ session, host, actions, publications }, set) => {
    await session.refresh();
    const applied = host.runtime.snapshots();
    const start = Date.now();
    let samples = 0;
    set({ ...both, expiresAt: start + expiry });
    await atGrantDecision(
      start,
      () => session.refresh(),
      () => start + elapsed + samples++,
    );
    if (valid) {
      expect(actions()).toHaveLength(2);
      expect(host.runtime.snapshots()).toHaveLength(3);
    } else {
      expect(host.runtime.snapshots()).toEqual(applied);
      expect(publications.at(-1)?.status).toStartWith("Could not refresh");
    }
    expect(samples).toBe(1);
  });
});

test("latest refresh wins if an older HTTP response completes after abort; stale mapping is not retained", async () => {
  await withCatalog(async ({ session, actions, publications, host }, set) => {
    await session.refresh();
    const [existing] = actions();
    expect(existing?.definition.pluginId).toBe(slug.name);
    set(remap(titleCase.name, "./old"));
    const fetchCatalog = globalThis.fetch;
    const waiting = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let aborted: boolean | undefined;
    const spy = spyOn(globalThis, "fetch").mockImplementationOnce(
      Object.assign(
        async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
          const response = await fetchCatalog(input);
          waiting.resolve();
          await release.promise;
          aborted = init?.signal?.aborted;
          return response;
        },
        { preconnect: fetchCatalog.preconnect },
      ),
    );
    try {
      const older = session.refresh();
      await waiting.promise;
      set(both);
      await session.refresh();
      expect(actions()).toHaveLength(2);
      expect(actions()[0]).toBe(existing);
      const applied = host.runtime.snapshots();
      release.resolve();
      await older;
      expect(aborted).toBe(true);
      expect(host.runtime.snapshots()).toEqual(applied);
      expect(publications).toHaveLength(2);
      await session.refresh();
      expect(actions()).toHaveLength(2);
      expect(publications.at(-1)?.status).toBe("Title action discovery complete.");
    } finally {
      release.resolve();
      spy.mockRestore();
    }
  });
});

test.each(["revoke", "cancelRefresh", "close"] as const)("late digest after %s cannot publish or change the applied plan", async (end) => {
  await withCatalog(async ({ session, publications, host, actions }, set, origin) => {
    await session.refresh();
    const initialPlan = host.runtime.snapshots();
    const independent = editorAt(origin);
    try {
      await independent.session.refresh();
      const siblingPlan = independent.host.runtime.snapshots();
      set(remap(titleCase.name, "./old"));
      const gate = holdDigest();
      try {
        const older = session.refresh();
        await gate.started;
        const reentrant: Promise<void>[] = [];
        const observer = host.runtime.onState(({ state }) => {
          if (state === "denied" || state === "stopped") reentrant.push(session.refresh());
        });
        session[end]();
        observer.dispose();
        const count = publications.length;
        gate.release();
        await Promise.all([older, ...reentrant]);
        expect(publications).toHaveLength(count);
        const remaining = host.runtime.snapshots();
        if (end === "cancelRefresh") expect(remaining).toEqual(initialPlan);
        else {
          expect(reentrant.length).toBeGreaterThan(0);
          expect(remaining.map(({ generation }) => generation)).toEqual(initialPlan.map(({ generation }) => generation));
          expect(remaining.every(({ state }) => state === (end === "close" ? "stopped" : "denied"))).toBe(true);
        }
        expect(independent.host.runtime.snapshots()).toEqual(siblingPlan);
        set(both);
        await session.refresh();
        expect(actions()).toHaveLength(end === "close" ? 1 : 2);
        if (end === "close") expect(host.runtime.snapshots()).toEqual(remaining);
        else expect(host.runtime.snapshots()).toHaveLength(3);
      } finally {
        gate.release();
        gate.restore();
      }
    } finally {
      await independent.host.runtime.shutdown();
    }
  });
});

test("network, late expiry and malformed mappings leave the last applied selection untouched", async () => {
  await withCatalog(async ({ session, actions, publications, host, notices }, set) => {
    await session.refresh();
    const original = actions();
    const applied = host.runtime.snapshots();
    const event = spyOn(Date, "now");
    const gate = holdDigest();
    try {
      const now = Date.now();
      event.mockReturnValue(now);
      set({ ...both, expiresAt: now + 500 });
      const expiring = session.refresh();
      await gate.started;
      event.mockReturnValue(now + 1_000);
      gate.release();
      await expiring;
    } finally {
      gate.release();
      gate.restore();
      event.mockRestore();
    }
    expect(publications.at(-1)?.status).toStartWith("Could not refresh");
    expect(actions()).toBe(original);
    expect(host.runtime.snapshots()).toEqual(applied);
    const malformed = remap(slug.name, "not-an-expose");
    const incompatible = remap(slug.name, "./wrong");
    for (const bad of [null, malformed, incompatible]) {
      set(bad);
      await session.refresh();
      expect(publications.at(-1)?.status).toStartWith("Could not refresh");
      expect(actions()).toBe(original);
      expect(host.runtime.snapshots()).toEqual(applied);
    }
    expect(notices).toContain("Refresh · incompatible-mf-mapping");
    set(both);
    await session.refresh();
    expect(actions()).toHaveLength(2);
    expect(actions()[0]).toBe(original[0]);
  });
});
