import { FEATURES } from "@/lib/edition";
import { useLicense } from "@/lib/license/use-license";

/** True when the license in force includes Advanced settings (Pro and Enterprise). */
export function useAdvanced(): boolean {
  return useLicense().features.includes(FEATURES.advanced);
}
