"use client";

import { useEffect, useState } from "react";

export function useRefreshOnReturn() {
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    function refresh() {
      if (document.visibilityState === "visible") setRevision((value) => value + 1);
    }
    document.addEventListener("visibilitychange", refresh);
    return () => document.removeEventListener("visibilitychange", refresh);
  }, []);
  return revision;
}
