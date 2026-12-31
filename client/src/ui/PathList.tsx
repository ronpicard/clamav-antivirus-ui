import { File, Folder, X } from "lucide-react";
import { baseName, shortPath } from "../lib/format";

/** A list of chosen files or folders, each removable when `onRemove` is given. */
export function PathList({ paths, onRemove }: { paths: string[]; onRemove?: (path: string) => void }) {
  return (
    <ul className="paths">
      {paths.map((path) => {
        const Icon = /[^.]\.\w{1,8}$/.test(baseName(path)) ? File : Folder;
        return (
          <li key={path}>
            <Icon size={16} aria-hidden />
            <code>{shortPath(path)}</code>
            {onRemove && (
              <button type="button" className="icon-button" aria-label={`Remove ${path}`} onClick={() => onRemove(path)}>
                <X size={15} aria-hidden />
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
