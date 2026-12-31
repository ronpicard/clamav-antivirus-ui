import { SETTINGS_SECTIONS, useApp, type SettingsSection } from "../../state/app";
import { Tabs } from "../../ui/ui";
import { Configuration } from "./Configuration";
import { Engine } from "./Engine";
import { General } from "./General";
import { Help } from "./Help";
import { Network } from "./Network";

const SECTIONS: Record<SettingsSection, { label: string; view: () => JSX.Element }> = {
  general: { label: "General", view: General },
  engine: { label: "ClamAV", view: Engine },
  configuration: { label: "Config files", view: Configuration },
  network: { label: "Network", view: Network },
  help: { label: "Help", view: Help },
};

export function SettingsPage() {
  const { section, go } = useApp();
  const View = SECTIONS[section].view;
  return (
    <>
      <h1>Settings</h1>
      <Tabs
        label="Settings section"
        value={section}
        onChange={(id) => go("settings", id)}
        options={SETTINGS_SECTIONS.map((id) => ({ id, label: SECTIONS[id].label }))}
      />
      <View />
    </>
  );
}
