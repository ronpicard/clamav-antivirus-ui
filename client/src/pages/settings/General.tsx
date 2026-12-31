import { useState } from "react";
import { Plus } from "lucide-react";
import { useTheme, type Theme } from "../../lib/preferences";
import { useApp } from "../../state/app";
import { FolderPicker } from "../../ui/FolderPicker";
import { PathList } from "../../ui/PathList";
import { Button, Card, Row, Section, Switch, Tabs } from "../../ui/ui";

export function General() {
  const { autoStart, settings, saveSettings } = useApp();
  const [theme, setTheme] = useTheme();
  const [picking, setPicking] = useState(false);
  const exclusions = settings?.exclusions ?? [];
  const starts = [
    { id: "realtime", title: "Turn on real-time protection", text: "Recommended. Files are only watched while the app is open" },
    { id: "schedules", title: "Restore the recommended schedules", text: "Adds the daily update and weekly scan if they're missing. macOS and Linux only" },
    { id: "daemon", title: "Start the background engine", text: "Only useful for other programs that use clamd. May ask for your password" },
  ] as const;

  return (
    <>
      <Section title="Appearance">
        <Card>
          <Row
            title="Theme"
            control={
              <Tabs<Theme>
                label="Theme"
                value={theme}
                onChange={setTheme}
                options={[{ id: "system", label: "Match system" }, { id: "light", label: "Light" }, { id: "dark", label: "Dark" }]}
              />
            }
          />
        </Card>
      </Section>

      <Section title="When the app opens">
        <Card>
          {starts.map(({ id, title, text }) => {
            const [on, set] = autoStart[id];
            return (
              <Row key={id} title={title} control={<Switch label={title} checked={on} onChange={set} />}>
                {text}
              </Row>
            );
          })}
        </Card>
      </Section>

      <Section
        title="Trusted files and folders"
        description="Scans and real-time protection skip these. Schedules use the list from when they were created."
        actions={<Button small icon={Plus} disabled={!settings} onClick={() => setPicking(true)}>Add</Button>}
      >
        <Card>
          {exclusions.length ? (
            <PathList paths={exclusions} onRemove={(path) => void saveSettings({ exclusions: exclusions.filter((p) => p !== path) })} />
          ) : (
            <p className="muted pad">Everything is checked. Add something here only if ClamAV keeps flagging a file you know is safe.</p>
          )}
        </Card>
      </Section>
      {picking && (
        <FolderPicker
          title="Trust a file or folder"
          files
          onClose={() => setPicking(false)}
          onPick={(path) => {
            setPicking(false);
            void saveSettings({ exclusions: [...exclusions, path] });
          }}
        />
      )}
    </>
  );
}
