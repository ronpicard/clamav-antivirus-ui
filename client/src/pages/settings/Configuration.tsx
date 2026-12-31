import { useCallback, useEffect, useRef, useState } from "react";
import { applyGuidedValues, guideFieldsFor, parseGuidedValues } from "../../lib/config-guide";
import { errorText, requestJson } from "../../lib/api";
import { useApp } from "../../state/app";
import { useFeedback } from "../../state/feedback";
import { Button, Card, Field, Notice, Section, Spinner, Tabs } from "../../ui/ui";

type File = "clamd" | "freshclam";
type Loaded = { which: File; path: string; content: string };

export function Configuration() {
  const { health, refresh } = useApp();
  const { notify, fail, confirm } = useFeedback();
  const [which, setWhich] = useState<File>("clamd");
  const [mode, setMode] = useState<"guided" | "raw">("guided");
  // What is on disk. Nothing can be saved until it has been read, and it says
  // which file it is, so one file's text can never end up in the other.
  const [saved, setSaved] = useState<Loaded | null>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const request = useRef(0);

  const load = useCallback(async (file: File) => {
    const id = ++request.current;
    setSaved(null);
    setError(null);
    try {
      const reply = await requestJson<{ path: string; content: string }>(`/api/config/${file}`);
      if (id !== request.current) return;
      setSaved({ which: file, ...reply });
      setDraft(reply.content);
    } catch (e) {
      if (id === request.current) setError(errorText(e));
    }
  }, []);
  useEffect(() => void load(which), [load, which]);

  const dirty = !!saved && draft !== saved.content;
  const fields = guideFieldsFor(which);
  const values = parseGuidedValues(draft, fields);

  const switchFile = async (next: File) => {
    if (next === which) return;
    const leave = !dirty || (await confirm({ title: "Discard your changes?", body: `Your edits to ${which}.conf haven't been saved.`, confirm: "Discard changes", danger: true }));
    if (leave) setWhich(next);
  };

  const save = async () => {
    if (!saved) return;
    setBusy(true);
    try {
      await requestJson(`/api/config/${saved.which}`, "PUT", { content: draft });
      setSaved({ ...saved, content: draft });
      const restart = saved.which === "clamd" && health?.clamav.daemonResponding;
      if (restart) await requestJson("/api/actions/clamd-service", "POST", { action: "restart" });
      notify(restart ? "Saved, and the background engine was restarted" : "Saved");
      void refresh();
    } catch (e) {
      fail(e);
    }
    setBusy(false);
  };

  const reset = async () => {
    const yes = await confirm({
      title: `Reset ${which}.conf?`,
      body: "The file is replaced with standard settings for this computer. A backup is saved next to it.",
      confirm: "Reset file",
      danger: true,
    });
    if (!yes) return;
    setBusy(true);
    try {
      await requestJson("/api/config/reset", "POST", { which });
      await load(which);
      notify(`${which}.conf was reset`);
    } catch (e) {
      fail(e);
    }
    setBusy(false);
  };

  return (
    <Section description="For people who know ClamAV. The previous version is kept as a backup each time you save.">
      <div className="toolbar">
        <Tabs<File> label="File" value={which} onChange={(next) => void switchFile(next)} options={[{ id: "clamd", label: "Scanner" }, { id: "freshclam", label: "Updates" }]} />
        <Tabs<"guided" | "raw"> label="Editor" value={mode} onChange={setMode} options={[{ id: "guided", label: "Form" }, { id: "raw", label: "Text" }]} />
        <Button small tone="quiet" disabled={busy} onClick={() => void reset()}>Reset to standard</Button>
      </div>
      {error && <Notice tone="warn"><span>{/ENOENT/.test(error) ? `${which}.conf doesn't exist yet. “Reset to standard” creates it.` : error}</span></Notice>}
      {!saved && !error && <Spinner />}
      {saved && (
        <>
          <code className="muted path">{saved.path}</code>
          {mode === "raw" ? (
            <textarea className="editor" aria-label={`${which}.conf`} spellCheck={false} value={draft} onChange={(e) => setDraft(e.target.value)} />
          ) : (
            <Card>
              <div className="form-grid">
                {fields.map((field) => (
                  <Field key={field.key} label={field.label} hint={field.hint}>
                    <input
                      className="mono"
                      list={`options-${field.key}`}
                      value={values[field.key]}
                      placeholder="Not set"
                      spellCheck={false}
                      onChange={(e) => setDraft(applyGuidedValues(draft, fields, { ...values, [field.key]: e.target.value }))}
                    />
                    <datalist id={`options-${field.key}`}>{field.options?.map((option) => <option key={option} value={option} />)}</datalist>
                  </Field>
                ))}
              </div>
            </Card>
          )}
          <div className="save-bar">
            <Button tone="primary" busy={busy} disabled={!dirty} onClick={() => void save()}>Save changes</Button>
            <Button disabled={!dirty || busy} onClick={() => setDraft(saved.content)}>Discard</Button>
            <span className="muted">{dirty ? "You have unsaved changes" : "No unsaved changes"}</span>
          </div>
        </>
      )}
    </Section>
  );
}
