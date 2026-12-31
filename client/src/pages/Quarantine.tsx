import { useState } from "react";
import { Archive, Copy } from "lucide-react";
import { requestJson } from "../lib/api";
import { baseName, formatBytes, formatWhen, isInHome, plural, shortFolder, shortPath } from "../lib/format";
import type { QuarantineItem } from "../lib/types";
import { useApp } from "../state/app";
import { useFeedback } from "../state/feedback";
import { useThreats } from "../state/threats";
import { Button, Card, Empty, Notice, Section, Spinner } from "../ui/ui";

function Details({ item }: { item: QuarantineItem }) {
  const { fail, notify } = useFeedback();
  const [hash, setHash] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const compute = async () => {
    setBusy(true);
    try {
      setHash((await requestJson<{ sha256: string }>("/api/quarantine/inspect", "POST", { name: item.name })).sha256);
    } catch (e) {
      fail(e);
    }
    setBusy(false);
  };
  return (
    <dl className="details">
      <dt>Came from</dt>
      <dd>{item.originalPath ? <code>{shortPath(item.originalPath)}</code> : "Not recorded. It was quarantined by an older version or another tool"}</dd>
      <dt>Held at</dt>
      <dd><code>{shortPath(item.path)}</code></dd>
      <dt>Checksum</dt>
      <dd>
        {hash ? (
          <>
            <code>{hash}</code>
            <Button
              small
              icon={Copy}
              onClick={() => navigator.clipboard.writeText(hash).then(() => notify("Checksum copied"), () => fail(new Error("Select the checksum to copy it")))}
            >
              Copy
            </Button>
          </>
        ) : (
          <Button small busy={busy} onClick={() => void compute()}>Calculate SHA-256</Button>
        )}
        <p className="muted">Search for this on a site such as VirusTotal to get a second opinion without uploading the file.</p>
      </dd>
    </dl>
  );
}

export function QuarantinePage() {
  const { refresh } = useApp();
  const { quarantine: items, quarantineError, reloadQuarantine } = useThreats();
  const { confirm, notify, fail } = useFeedback();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Items can disappear while selected, e.g. when deleted from another window.
  const chosen = items?.filter((item) => selected.has(item.name)) ?? [];
  const allChosen = !!items?.length && chosen.length === items.length;
  const toggle = (name: string) => {
    const next = new Set(selected);
    if (!next.delete(name)) next.add(name);
    setSelected(next);
  };

  const each = async (targets: QuarantineItem[], action: (item: QuarantineItem) => Promise<unknown>, done: (count: number) => string) => {
    setBusy(true);
    const failures: string[] = [];
    for (const item of targets) {
      try {
        await action(item);
      } catch (e) {
        failures.push(`${item.name}: ${e instanceof Error ? e.message : e}`);
      }
    }
    const finished = targets.length - failures.length;
    if (finished) notify(done(finished));
    if (failures.length) fail(new Error(failures.join("\n")));
    setSelected(new Set());
    await reloadQuarantine();
    setBusy(false);
  };

  const describe = (targets: QuarantineItem[]) => (targets.length === 1 ? `“${targets[0].name}”` : plural(targets.length, "file"));

  const remove = async (targets: QuarantineItem[]) => {
    const yes = await confirm({
      title: `Delete ${describe(targets)}?`,
      body: "This can't be undone.",
      confirm: "Delete",
      danger: true,
    });
    if (yes) await each(targets, ({ name }) => requestJson("/api/quarantine/delete", "POST", { name }), (n) => `Deleted ${plural(n, "file")}`);
  };

  const restore = async (targets: QuarantineItem[], exclude: boolean) => {
    const [only] = targets;
    // The helper only restores into the home folder; anything else goes to the Desktop.
    const known = only.originalPath && isInHome(only.originalPath);
    const destination =
      targets.length > 1 ? "Each goes back where it came from, or to the Desktop when that isn't possible."
      : `It goes back to ${known ? shortFolder(only.originalPath!) : "the Desktop"}.`;
    const yes = await confirm({
      title: `Restore ${describe(targets)}?`,
      body: (
        <>
          <p>ClamAV identified {targets.length === 1 ? `this file as ${only.threat ?? "a threat"}` : "these files as threats"}. Only restore what you are sure is safe.</p>
          <p>{destination}{exclude && " Scans will skip it from now on. You can change that in Settings."}</p>
        </>
      ),
      confirm: exclude ? "Restore and trust" : "Restore",
      danger: true,
    });
    if (!yes) return;
    let last = "";
    await each(
      targets,
      async ({ name }) => {
        last = (await requestJson<{ restoredTo: string }>("/api/quarantine/restore", "POST", { name, exclude })).restoredTo;
      },
      (n) => (n === 1 ? `Restored to ${shortPath(last)}` : `Restored ${plural(n, "file")}`),
    );
    if (exclude) void refresh();
  };

  return (
    <>
      <h1>Quarantine</h1>
      <p className="lead">Harmful files are moved here so they can't do anything. They stay until you delete or restore them.</p>
      {quarantineError && <Notice tone="danger">{quarantineError}</Notice>}
      <Section>
        <Card>
          {!items && !quarantineError && <div className="pad"><Spinner /></div>}
          {items?.length === 0 && <Empty icon={Archive} title="Nothing in quarantine">Threats found by scans or real-time protection will show up here.</Empty>}
          {!!items?.length && (
            <>
              <div className="bulk">
                <label className="check">
                  <input type="checkbox" checked={allChosen} onChange={() => setSelected(new Set(allChosen ? [] : items.map((i) => i.name)))} />
                  {chosen.length ? `${chosen.length} selected` : "Select all"}
                </label>
                {chosen.length > 0 && (
                  <div className="actions">
                    <Button small disabled={busy} onClick={() => void restore(chosen, false)}>Restore</Button>
                    <Button small tone="danger" disabled={busy} onClick={() => void remove(chosen)}>Delete</Button>
                  </div>
                )}
              </div>
              <ul className="held">
                {items.map((item) => (
                  <li key={item.name}>
                    <div className="held-main">
                      <input type="checkbox" aria-label={`Select ${item.name}`} checked={selected.has(item.name)} onChange={() => toggle(item.name)} />
                      <button type="button" className="held-open" aria-expanded={open === item.name} onClick={() => setOpen(open === item.name ? null : item.name)}>
                        <strong>{item.originalPath ? baseName(item.originalPath) : item.name}</strong>
                        <span className="threat-name">{item.threat ?? "Threat name not recorded"}</span>
                        <span className="muted">{formatWhen(item.quarantinedAt)}, {formatBytes(item.size)}</span>
                      </button>
                    </div>
                    {open === item.name && (
                      <div className="held-more">
                        <Details item={item} />
                        <div className="actions">
                          <Button small tone="danger" disabled={busy} onClick={() => void remove([item])}>Delete</Button>
                          <Button small disabled={busy} onClick={() => void restore([item], false)}>Restore</Button>
                          <Button small tone="quiet" disabled={busy} onClick={() => void restore([item], true)}>Restore and trust</Button>
                        </div>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
        </Card>
      </Section>
    </>
  );
}
