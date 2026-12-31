import { useEffect, useState } from "react";
import { errorText, requestJson } from "../../lib/api";
import { useApp } from "../../state/app";
import { useFeedback } from "../../state/feedback";
import { Button, Card, Field, Notice, Row, Section, Switch } from "../../ui/ui";

type Preset = { id: string; label: string; servers: string[] | null };

export function Network() {
  const { health, refresh, switchProtection, switching } = useApp();
  const { notify, fail } = useFeedback();
  const [presets, setPresets] = useState<Preset[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [choice, setChoice] = useState<string | null>(null);
  const [primary, setPrimary] = useState("");
  const [secondary, setSecondary] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    requestJson<{ items: Preset[] }>("/api/dns/presets").then((r) => setPresets(r.items), (e) => setError(errorText(e)));
  }, []);

  const dns = health?.dns;
  const firewall = health?.firewall;
  const current = dns?.automatic ? "automatic" : (dns?.matchedPreset ?? "custom");
  const selected = choice ?? current;
  const options: Preset[] = [
    { id: "automatic", label: "Automatic", servers: null },
    ...presets.filter((preset) => preset.id !== "custom" && preset.id !== "automatic"),
    { id: "custom", label: "Other servers", servers: current === "custom" ? (dns?.servers ?? null) : null },
  ];

  const apply = async () => {
    setBusy(true);
    try {
      await requestJson("/api/dns/apply", "POST", {
        preset: selected,
        ...(selected === "custom" && { primary: primary.trim(), secondary: secondary.trim() || undefined }),
      });
      notify("DNS changed");
      await refresh();
      setChoice(null);
    } catch (e) {
      fail(e);
    }
    setBusy(false);
  };

  return (
    <>
      <Section title="Firewall">
        <Card>
          <Row
            title="System firewall"
            control={
              <Switch
                label="Firewall"
                checked={firewall?.active === true}
                busy={switching === "firewall"}
                disabled={typeof firewall?.active !== "boolean" || !!switching}
                onChange={(on) => void switchProtection("firewall", on)}
              />
            }
          >
            {firewall?.active === null ? firewall.detail : "Blocks unwanted incoming connections. Changing it may ask for your password"}
          </Row>
        </Card>
      </Section>

      <Section
        title="DNS"
        description={dns?.service ? `Looks up website addresses for ${dns.service}. Some services also block known harmful sites.` : "Looks up website addresses. Some services also block known harmful sites."}
      >
        {error && <Notice tone="danger">{error}</Notice>}
        {dns && !dns.supported ? (
          <Notice tone="info">{dns.detail || "DNS can't be changed from this app on this system."}</Notice>
        ) : (
          <Card>
            <div role="radiogroup" aria-label="DNS service">
              {options.map(({ id, label, servers }) => (
                <label key={id} className="choice choice-compact">
                  <input type="radio" name="dns" checked={!!dns && selected === id} disabled={!dns || busy} onChange={() => setChoice(id)} />
                  <span>
                    <strong>{label}{dns && current === id && <span className="tag">In use</span>}</strong>
                    <span className="muted">{id === "automatic" ? "Use what your router or network provides" : (servers?.join(", ") ?? "Enter your own")}</span>
                  </span>
                </label>
              ))}
            </div>
            {choice === "custom" && (
              <div className="choice-extra field-row">
                <Field label="First server"><input className="mono" inputMode="decimal" value={primary} placeholder="1.1.1.1" onChange={(e) => setPrimary(e.target.value)} /></Field>
                <Field label="Second server (optional)"><input className="mono" inputMode="decimal" value={secondary} placeholder="1.0.0.1" onChange={(e) => setSecondary(e.target.value)} /></Field>
              </div>
            )}
            <div className="card-foot">
              <Button
                tone="primary"
                busy={busy}
                disabled={!choice || (choice === current && choice !== "custom") || (choice === "custom" && !primary.trim())}
                onClick={() => void apply()}
              >
                Change DNS
              </Button>
              <span className="muted">You may be asked for your password.</span>
            </div>
          </Card>
        )}
      </Section>
    </>
  );
}
