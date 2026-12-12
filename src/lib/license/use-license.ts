import { useEffect, useState } from "react";
import { FREE_LIMITS } from "../edition";
import { getLicense } from "./functions";
import type { LicenseInfo } from "./types";

const EVENT = "portbee:license-changed";
const START: LicenseInfo = {
  status: { state: "none" },
  installId: "",
  limits: FREE_LIMITS,
  features: [],
  usage: { switches: 0, subnets: 0, renewals: 0, buttons: 0 },
  build: { state: "development" },
};

// Shared by every tool on the page, so the license is fetched once.
let latest: LicenseInfo | null = null;
let loading: Promise<LicenseInfo> | null = null;

/** Fetches the license again and tells every tool. Call after activating, removing, or when counts change. */
export function refreshLicense(next?: LicenseInfo): Promise<LicenseInfo> {
  const run = next ? Promise.resolve(next) : getLicense();
  loading = run
    .then((info) => {
      latest = info;
      window.dispatchEvent(new CustomEvent<LicenseInfo>(EVENT, { detail: info }));
      return info;
    })
    .finally(() => {
      loading = null;
    });
  return loading;
}

/** The license and the limits in force. Shows the free limits until the server answers. */
export function useLicense(): LicenseInfo {
  const [info, setInfo] = useState<LicenseInfo>(latest ?? START);
  useEffect(() => {
    const listener = (event: Event) => setInfo((event as CustomEvent<LicenseInfo>).detail);
    window.addEventListener(EVENT, listener);
    if (latest) setInfo(latest);
    else void (loading ?? refreshLicense()).catch(() => undefined);
    return () => window.removeEventListener(EVENT, listener);
  }, []);
  return info;
}
