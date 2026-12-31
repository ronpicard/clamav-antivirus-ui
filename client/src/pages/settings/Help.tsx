import type { ReactNode } from "react";
import { useApp } from "../../state/app";
import { Card, Section } from "../../ui/ui";

const QUESTIONS: { question: string; answer: ReactNode }[] = [
  {
    question: "What is ClamAV, and what does this app add?",
    answer: "ClamAV is a free antivirus engine made by Cisco Talos. It has no window of its own. This app installs, runs and configures it for you. Nothing you scan leaves your computer.",
  },
  {
    question: "A file I trust was flagged. What now?",
    answer: "Open Quarantine, select the file and choose “Restore and trust”. It goes back where it was and future scans skip it. If you aren't sure, calculate its checksum there and search for it on a site such as VirusTotal first.",
  },
  {
    question: "Does real-time protection block a file before I open it?",
    answer: "No. A file is checked right after it arrives or changes, usually within seconds, and moved to quarantine if it is harmful. It only works while this app is open. Scheduled scans also run when it is closed.",
  },
  {
    question: "Why were some files skipped?",
    answer: "ClamAV can only read files your user account can read. On macOS you can give this app Full Disk Access in System Settings, under Privacy & Security.",
  },
  {
    question: "Why am I asked for my password?",
    answer: "Changing the firewall, DNS or system services needs an administrator. The app always tries without one first.",
  },
];

export function Help() {
  const { health } = useApp();
  return (
    <>
      <Section>
        <Card>
          {QUESTIONS.map(({ question, answer }) => (
            <details key={question} className="past">
              <summary><strong>{question}</strong></summary>
              <div className="past-body prose">{answer}</div>
            </details>
          ))}
        </Card>
      </Section>
      <Section title="More">
        <Card>
          <ul className="links">
            <li><a href="https://docs.clamav.net/" target="_blank" rel="noreferrer">ClamAV documentation</a></li>
            <li><a href="https://github.com/ronpicard/clamav-antivirus-ui/issues" target="_blank" rel="noreferrer">Report a problem with this app</a></li>
          </ul>
        </Card>
        <p className="muted note">
          ClamAV Control {__APP_VERSION__}
          {health?.clamav.version && `, ClamAV ${health.clamav.version}`}. Press ⌘ or Ctrl with 1 to 6 to switch pages.
        </p>
      </Section>
    </>
  );
}
