import { createRootRoute, HeadContent, Outlet, Scripts } from "@tanstack/react-router";
import { APP_NAME, APP_TAGLINE } from "@/lib/app-meta";
import { THEME_BOOT_SCRIPT } from "@/lib/appearance/apply";
import { DEFAULT_THEME } from "@/lib/appearance/types";
import appCss from "../styles.css?url";

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: APP_NAME },
      { name: "description", content: APP_TAGLINE },
      { name: "theme-color", content: "#F5B82E" },
    ],
    links: [
      { rel: "icon", href: "/favicon.ico", sizes: "48x48" },
      { rel: "icon", type: "image/svg+xml", href: "/favicon.svg" },
      { rel: "apple-touch-icon", href: "/apple-touch-icon.png" },
      { rel: "manifest", href: "/site.webmanifest" },
      { rel: "stylesheet", href: appCss },
    ],
  }),
  component: RootDocument,
});

function RootDocument() {
  // The default look from the first paint; the boot script swaps in a remembered one.
  return (
    <html lang="en" className="antialiased" data-theme={DEFAULT_THEME} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
        <HeadContent />
      </head>
      <body className="min-h-dvh bg-bg text-fg">
        <Outlet />
        <Scripts />
      </body>
    </html>
  );
}
