import { useEffect, useState, type ReactNode } from "react";
import { getMeta } from "../api/client";
import { Link, usePath } from "../router";
import { AppHeader } from "../ui";
import { useSession } from "../api/session";
import { SettingsMenu } from "./SettingsMenu";
import { PersonMenu } from "./PersonMenu";
import { canControlDemo } from "../screens/demo/demoView";

const icon = (d: ReactNode) => (
  <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{d}</svg>
);
const NAV: { to: string; label: string; icon: ReactNode }[] = [
  { to: "/workbench", label: "Workbench", icon: icon(<path d="M4 5h16v11H9l-5 4z" />) },
  { to: "/survey", label: "Caira Survey Insights", icon: icon(<><path d="M4 20V10M10 20V4M16 20v-7M22 20H2" /></>) },
  { to: "/quality", label: "Quality and ROI", icon: icon(<><path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z" /><path d="M9 12l2 2 4-4" /></>) },
  { to: "/gold-cases", label: "Gold Cases", icon: icon(<><path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z" /></>) },
  { to: "/monitoring", label: "Agent Monitoring", icon: icon(<><path d="M3 12h4l3-7 4 14 3-7h4" /></>) },
];
/** Demo Control Center: Simulator sessions of people with demo.control only. */
const DEMO_NAV = { to: "/demo", label: "Demo Control Center", icon: icon(<><circle cx="12" cy="12" r="9" /><path d="M10 8.5v7l5.5-3.5z" /></>) };
/** Live shows these screens; Quality and ROI, and Gold Cases are simulation screens for now. */
const LIVE_SCREENS = new Set(["/workbench", "/survey", "/monitoring"]);

/**
 * Header for every signed-in screen: white logos, navigation pills, the one Simulated Data chip, Settings, agent chip.
 * `children` sit before Settings (the Workbench status control).
 */
const PILL = { display: "inline-flex", alignItems: "center", fontSize: 13, fontWeight: 700, color: "#E4E0FA", background: "#2D2766", border: "1px solid var(--chrome-line)", borderRadius: 999, padding: "4px 12px", whiteSpace: "nowrap" } as const;

/** Live: the pill says AI customers are playing the chats, and when the model key is missing that the Mock provider plays them. */
function LivePill() {
  const [text, setText] = useState("AI Customers · Simulated");
  useEffect(() => {
    let on = true;
    void getMeta().then((r) => { if (on && r.ok && r.data.liveAi && !r.data.liveAi.ready) setText("AI Customers · Mock, No Model Key"); });
    return () => { on = false; };
  }, []);
  return <span title="Simulated customers played by AI. Nothing is real." style={PILL}>{text}</span>;
}

export function ScreenHeader({ children }: { children?: ReactNode }) {
  const path = usePath();
  const session = useSession();
  const live = session?.world === "ewallet";
  const nav = live ? NAV.filter((n) => LIVE_SCREENS.has(n.to)) : canControlDemo(session) ? [...NAV, DEMO_NAV] : NAV;
  return (
    <AppHeader nav={
      <nav aria-label="Screens" className="nav-pills">
        {nav.map((n) => {
          const on = n.to === "/gold-cases" ? path.startsWith("/gold-cases") : path === n.to;
          return (
            <Link key={n.to} to={n.to} aria-current={on ? "page" : undefined} className="nav-pill"
              style={{ fontWeight: 700, fontSize: 14, minHeight: 40, display: "inline-flex", alignItems: "center", textDecoration: "none", borderRadius: 999, boxSizing: "border-box", background: on ? "var(--purple)" : "transparent", color: on ? "#fff" : "#E4E0FA" }}>
              {n.icon}{n.label}
            </Link>
          );
        })}
      </nav>
    }>
      {live && <LivePill />}
      {session?.mode === "simulator" && (
        <span title="Fictional Malaysian customers" style={PILL}>
          Simulated Data
        </span>
      )}
      {children}
      <SettingsMenu />
      <PersonMenu />
    </AppHeader>
  );
}
