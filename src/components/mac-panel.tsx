import { Check, Copy } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import { Segmented } from "@/components/ui/segmented";
import { Textarea } from "@/components/ui/textarea";
import { formatMacText, type MacStyle } from "@/lib/mac/format";
import { onFormatterInput } from "@/lib/mac/handoff";
import { copyText } from "@/lib/copy";
import { macHex } from "@/lib/oui/vendor";

const STYLES: { id: MacStyle; label: string }[] = [
  { id: "cisco", label: "0000.0000.0000" },
  { id: "colon", label: "00:00:00:00:00:00" },
  { id: "dash", label: "00-00-00-00-00-00" },
];

const CASES: { id: "lower" | "upper"; label: string }[] = [
  { id: "lower", label: "Lowercase" },
  { id: "upper", label: "Uppercase" },
];

export function MacPanel() {
  const [input, setInput] = useState("");
  const [style, setStyle] = useState<MacStyle>("colon");
  const [upper, setUpper] = useState(true);
  const [copied, setCopied] = useState(false);

  useEffect(() => onFormatterInput(setInput), []);

  const output = useMemo(() => formatMacText(input, style, upper), [input, style, upper]);

  // The output box keeps every line in place, so it lines up with the input.
  // Copy takes only the lines that are real MAC addresses.
  const { macsOnly, ignored } = useMemo(() => {
    const lines = output.split("\n");
    return {
      macsOnly: lines.filter((line) => macHex(line) !== null).join("\n"),
      ignored: lines.filter((line) => line.trim() !== "" && macHex(line) === null).length,
    };
  }, [output]);

  async function copy() {
    try {
      await copyText(macsOnly);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-start gap-x-10 gap-y-4">
        <Segmented
          name="mac-format"
          label="Format"
          value={style}
          options={STYLES}
          onChange={setStyle}
          mono
        />
        <Segmented
          name="mac-case"
          label="Case"
          value={upper ? "upper" : "lower"}
          options={CASES}
          onChange={(next) => setUpper(next === "upper")}
        />
      </div>

      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-2">
        <Panel title="Input">
          <Textarea
            aria-label="MAC addresses to format"
            value={input}
            onChange={(event) => setInput(event.target.value)}
            spellCheck={false}
            rows={12}
            placeholder="One MAC address per line, in any format"
          />
        </Panel>
        <Panel
          title="Output"
          actions={
            <Button type="button" variant="secondary" size="sm" onClick={copy} disabled={!macsOnly}>
              {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
              {copied ? "Copied" : "Copy"}
            </Button>
          }
        >
          <Textarea
            aria-label="Formatted MAC addresses"
            readOnly
            value={output}
            spellCheck={false}
            rows={12}
            className="bg-raised/60"
          />
          {ignored > 0 ? (
            <p className="mt-2 text-xs text-muted">
              {ignored} {ignored === 1 ? "line is" : "lines are"} not a MAC address, so Copy leaves{" "}
              {ignored === 1 ? "it" : "them"} out.
            </p>
          ) : null}
        </Panel>
      </div>
    </div>
  );
}
