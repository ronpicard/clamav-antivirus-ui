import { useCallback, useEffect, useState } from "react";
import { errorText, requestJson } from "../lib/api";
import type { ScheduleList } from "../lib/types";

export function useSchedules() {
  const [list, setList] = useState<ScheduleList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(async () => {
    try {
      setList(await requestJson<ScheduleList>("/api/cron"));
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
  }, []);
  useEffect(() => void reload(), [reload]);
  return { list, error, reload };
}
