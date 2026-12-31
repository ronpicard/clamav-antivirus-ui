import { useState } from "react";
import { Activity, CircleAlert, CircleCheck, Info, Plus, ShieldAlert } from "lucide-react";
import { baseName, formatWhen, midSentence, plural, shortFolder } from "../lib/format";
import { isInstalled } from "../lib/health";
import type { RtEvent } from "../lib/types";
import { useApp } from "../state/app";
import { useThreats } from "../state/threats";
import { FolderPicker } from "../ui/FolderPicker";
import { PathList } from "../ui/PathList";
import { Button, Card, Empty, Notice, Row, Section, Switch, Tabs } from "../ui/ui";

const EVENT_LOOK = {
  clean: { icon: CircleCheck, tone: "ok" },
  threat: { icon: ShieldAlert, tone: "danger" },
  error: { icon: CircleAlert, tone: "warn" },
  info: { icon: Info, tone: "neutral" },
} as const;

type Filter = "all" | "threat" | "error";

function EventRow({ event }: { event: RtEvent }) {
  const { icon: Icon, tone } = EVENT_LOOK[event.status];
  return (
    <li>
      <span className={`tone-${tone}`}><Icon size={16} aria-label={event.status} /></span>
      <span className="event-text">
        {event.file && event.status !== "info" ? (
          <>
            <strong>{baseName(event.file)}</strong>
            <span className="muted path">{event.status === "clean" ? shortFolder(event.file) : event.detail}</span>
          </>
        ) : (
          event.detail
        )}
      </span>
      <time className="muted">{new Date(event.ts).toLocaleTimeString()}</time>
    </li>
  );
}

export function LivePage() {
  const { health, switchProtection, switching, saveSettings, settings } = useApp();
  const { events, counts } = useThreats();
  const [filter, setFilter] = useState<Filter>("all");
  const [picking, setPicking] = useState(false);
  const [saving, setSaving] = useState(false);

  const monitor = health?.realtimeMonitor;
  const running = !!monitor?.running;
  const folders = settings?.watchedFolders ?? (running ? monitor!.watchedDirs : null);
  const shown = events.filter((event) => filter === "all" || event.status === filter).reverse();

  const changeFolders = async (watchedFolders: string[] | null) => {
    setSaving(true);
    await saveSettings({ watchedFolders });
    setSaving(false);
  };

  return (
    <>
      <h1>Real-time protection</h1>
      {monitor?.error && <Notice tone="danger">Protection stopped by itself: {monitor.error}</Notice>}
      <Section>
        <Card>
          <Row
            icon={Activity}
            tone={running ? "ok" : "warn"}
            title={running ? "On" : "Off"}
            control={
              <Switch
                label="Real-time protection"
                checked={running}
                busy={switching === "realtime"}
                disabled={!isInstalled(health) || !!switching}
                onChange={(on) => void switchProtection("realtime", on)}
              />
            }
          >
            {running
              ? `Since ${midSentence(formatWhen(monitor!.startedAt!))}: ${plural(counts.filesScanned, "file")} checked, ${plural(counts.threatsFound, "threat")} found`
              : "Turn on to check files as they are downloaded, created or changed"}
          </Row>
        </Card>
        <p className="muted note">Files are checked right after they arrive, not before they can be opened. It works while this app is open.</p>
      </Section>

      <Section
        title="Watched folders"
        description="Subfolders are included."
        actions={
          <>
            {settings?.watchedFolders && <Button small tone="quiet" disabled={saving} onClick={() => void changeFolders(null)}>Use defaults</Button>}
            <Button small icon={Plus} busy={saving} disabled={!settings || !folders} onClick={() => setPicking(true)}>Add folder</Button>
          </>
        }
      >
        <Card>
          {folders ? (
            <PathList
              paths={folders}
              onRemove={folders.length > 1 && !saving ? (path) => void changeFolders(folders.filter((p) => p !== path)) : undefined}
            />
          ) : (
            <p className="muted pad">Downloads, Documents, Desktop and temporary files. Turn protection on to change this.</p>
          )}
        </Card>
      </Section>

      <Section
        title="Activity"
        actions={
          <Tabs<Filter>
            label="Filter activity"
            value={filter}
            onChange={setFilter}
            options={[{ id: "all", label: "Everything" }, { id: "threat", label: "Threats" }, { id: "error", label: "Not checked" }]}
          />
        }
      >
        <Card>
          {shown.length ? (
            <ul className="events">{shown.map((event) => <EventRow key={`${event.ts}-${event.file}-${event.detail}`} event={event} />)}</ul>
          ) : (
            <Empty icon={Activity} title={filter === "threat" ? "No threats" : filter === "error" ? "Nothing was missed" : "No activity yet"}>
              {filter === "all" && (running ? "Files show up here as they are checked." : "Protection is off, so nothing is being checked.")}
            </Empty>
          )}
        </Card>
      </Section>
      {picking && folders && (
        <FolderPicker
          title="Watch a folder"
          onClose={() => setPicking(false)}
          onPick={(path) => {
            setPicking(false);
            void changeFolders([...folders, path]);
          }}
        />
      )}
    </>
  );
}
