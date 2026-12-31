import { useEffect, useState } from "react";
import { ChevronRight, CornerLeftUp, File, Folder } from "lucide-react";
import { errorText, requestJson } from "../lib/api";
import { baseName, shortPath } from "../lib/format";
import type { FolderListing } from "../lib/types";
import { Button, Dialog, Notice, Spinner } from "./ui";

/** Browse the home folder and choose a folder (or, with `files`, a single file). */
export function FolderPicker({
  title,
  files = false,
  onPick,
  onClose,
}: {
  title: string;
  files?: boolean;
  onPick: (path: string) => void;
  onClose: () => void;
}) {
  const [folder, setFolder] = useState("");
  const [listing, setListing] = useState<FolderListing | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    setSelected(null);
    requestJson<FolderListing>(`/api/browse?path=${encodeURIComponent(folder)}`).then(
      (next) => {
        if (!current) return;
        setListing(next);
        setError(null);
      },
      (e) => current && setError(errorText(e)),
    );
    return () => {
      current = false;
    };
  }, [folder]);

  const items = listing?.items.filter((item) => files || item.kind === "folder") ?? [];
  const target = selected ?? listing?.path;

  return (
    <Dialog
      title={title}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button tone="primary" disabled={!target || !!error} onClick={() => target && onPick(target)}>
            Choose {target && target !== listing?.home ? `“${baseName(target)}”` : "home folder"}
          </Button>
        </>
      }
    >
      <div className="picker-path">
        <Button
          small
          icon={CornerLeftUp}
          disabled={!listing?.parent && !error}
          onClick={() => setFolder(error ? "" : (listing?.parent ?? ""))}
        >
          Up
        </Button>
        <code>{listing ? shortPath(listing.path) : "…"}</code>
      </div>
      {error && <Notice tone="danger">{error}</Notice>}
      <ul className="picker-list">
        {!listing && !error && (
          <li className="picker-empty">
            <Spinner />
          </li>
        )}
        {listing && !items.length && <li className="picker-empty muted">No {files ? "files or folders" : "folders"} in here</li>}
        {items.map((item) => {
          const Icon = item.kind === "folder" ? Folder : File;
          return (
            <li key={item.path}>
              <button
                type="button"
                className="picker-item"
                aria-pressed={selected === item.path}
                onClick={() => setSelected(item.path)}
                onDoubleClick={() => item.kind === "folder" && setFolder(item.path)}
              >
                <Icon size={17} aria-hidden />
                <span>{item.name}</span>
              </button>
              {item.kind === "folder" && (
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`Open ${item.name}`}
                  onClick={() => setFolder(item.path)}
                >
                  <ChevronRight size={17} aria-hidden />
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </Dialog>
  );
}
