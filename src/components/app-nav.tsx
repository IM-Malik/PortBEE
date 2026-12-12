import { Link } from "@tanstack/react-router";
import { Menu, X } from "lucide-react";
import { BrandIcon, BrandWordmark } from "@/components/brand";
import { useLicense } from "@/lib/license/use-license";
import { useState } from "react";
import { TOOL_GROUPS, TOOLS, type Tool, type ToolTab } from "@/components/tools";
import type { AppSearch } from "@/lib/nav/search";
import { cn } from "@/lib/utils";

/**
 * The tool menu. On a wide screen it is a sidebar; on a narrow one a bar with the current tool and
 * a Menu button that pulls the same grouped list down. Both take their colours from the look in use.
 */
export function AppNav({
  tools = TOOLS,
  current,
  addressOf,
}: {
  /** The tools this role may open. */
  tools?: Tool[];
  /** null while Settings is open, so no tool shows as selected. */
  current: ToolTab | null;
  /** The address of a tool (what makes each item a real link: it can be opened in a new tab). */
  addressOf: (tab: ToolTab) => AppSearch;
}) {
  const [open, setOpen] = useState(false);
  // A modified (or unsigned) copy says so where everyone sees it.
  const { build } = useLicense();
  const currentTool = tools.find((tool) => tool.id === current);
  const CurrentIcon = currentTool?.icon;

  return (
    <aside className="pn-side sticky top-0 z-30 border-b border-side-line bg-side text-side-fg md:flex md:h-dvh md:w-60 md:shrink-0 md:flex-col md:border-b-0 md:border-r">
      <div className="flex items-center gap-1.5 px-4 py-3 md:px-5 md:pb-6 md:pt-6">
        <BrandIcon className="h-14 w-auto" />
        <BrandWordmark className="h-[22px] text-side-fg" />
        {/* Narrow screens: the tool in use, and the button that pulls the menu down. */}
        {currentTool && CurrentIcon ? (
          <span className="ml-1 flex min-w-0 items-center gap-1.5 truncate text-sm text-side-muted md:hidden">
            <span aria-hidden="true">·</span>
            <CurrentIcon className="size-4 shrink-0 text-side-accent" aria-hidden="true" />
            <span className="truncate">{currentTool.label}</span>
          </span>
        ) : null}
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          aria-controls="tool-menu"
          className="pn-nav-item ml-auto flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1.5 text-sm text-side-fg hover:bg-side-active md:hidden"
        >
          {open ? (
            <X className="size-4" aria-hidden="true" />
          ) : (
            <Menu className="size-4" aria-hidden="true" />
          )}
          Menu
        </button>
      </div>

      <nav
        id="tool-menu"
        aria-label="Tools"
        className={cn(
          "max-h-[75dvh] flex-col gap-5 overflow-y-auto overflow-x-hidden border-t border-side-line px-3 pb-4 pt-3 md:flex md:max-h-none md:min-h-0 md:flex-1 md:gap-6 md:border-t-0 md:pt-0",
          open ? "flex" : "hidden",
        )}
      >
        {TOOL_GROUPS.filter((group) => tools.some((tool) => tool.group === group)).map((group) => (
          <div key={group} className="flex flex-col gap-1">
            <p className="pn-nav-group px-3 pb-1 text-xs font-medium text-side-muted">{group}</p>
            {tools
              .filter((tool) => tool.group === group)
              .map((tool) => {
                const active = current === tool.id;
                const Icon = tool.icon;
                return (
                  <Link
                    key={tool.id}
                    to="/"
                    search={addressOf(tool.id)}
                    // Only the exact address counts as this link's page (the router would otherwise mark the default
                    // tool, whose address is empty, as open everywhere).
                    activeOptions={{ exact: true }}
                    data-group={group}
                    aria-current={active ? "page" : undefined}
                    onClick={() => setOpen(false)}
                    className={cn(
                      "pn-nav-item relative flex shrink-0 items-center gap-2.5 whitespace-nowrap rounded-md px-3 py-2 text-sm transition-colors",
                      active
                        ? "bg-side-active font-medium text-side-fg"
                        : "text-side-muted hover:bg-side-active/60 hover:text-side-fg",
                    )}
                  >
                    {active ? (
                      <span
                        className="pn-nav-bar absolute inset-y-1.5 left-0 w-0.5 rounded-full bg-side-accent"
                        aria-hidden="true"
                      />
                    ) : null}
                    <Icon
                      className={cn("size-4", active && "text-side-accent")}
                      aria-hidden="true"
                    />
                    {tool.label}
                  </Link>
                );
              })}
          </div>
        ))}
      </nav>

      <div className="hidden border-t border-side-line px-5 pb-5 pt-3 md:block">
        <p className="pn-side-note text-xs leading-relaxed text-side-muted">
          Scans run from the PortBee server, so results show what it can reach.
        </p>
        {build.state === "unofficial" ? (
          <p
            className="mt-2 rounded border border-down/40 bg-down/15 px-2 py-1 text-xs font-medium text-down"
            title={build.reason}
          >
            Unofficial build: modified or not a signed release
          </p>
        ) : build.state === "developer" ? (
          <p className="mt-2 text-xs text-side-muted" title={build.reason}>
            Developer build (test server)
          </p>
        ) : null}
      </div>
    </aside>
  );
}
