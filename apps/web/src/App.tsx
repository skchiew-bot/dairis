import { usePath } from "./router";
import { UiKit } from "./ui/UiKit";
import { Login } from "./screens/Login";
import { Survey } from "./screens/survey/Survey";
import { Quality } from "./screens/quality/Quality";
import { GoldCases } from "./screens/goldcases/GoldCases";
import { useSession } from "./api/session";
import { Settings } from "./screens/settings/Settings";
import { Workbench } from "./screens/workbench/Workbench";
import { Monitoring } from "./screens/monitoring/Monitoring";
import { DemoControl } from "./screens/demo/DemoControl";

export function App() {
  const path = usePath();
  const session = useSession();
  // Switching the demo user signs in again: remount so every screen reloads for the new person.
  // A Live session serves the Workbench, Caira Survey Insights, Agent Monitoring and Settings; Quality and ROI and Gold Cases are simulation screens.
  const live = session?.world === "ewallet" && path !== "/workbench" && path !== "/settings" && path !== "/ui-kit" && /^\/(quality|gold-cases|demo)/.test(path);
  return <div key={session?.token ?? "signed-out"}>{screen(live ? "/workbench" : path)}</div>;
}

function screen(path: string) {
  if (path.startsWith("/gold-cases")) return <GoldCases path={path} />;
  switch (path) {
    case "/ui-kit": return <UiKit />;
    case "/workbench": return <Workbench />;
    case "/settings": return <Settings />;
    case "/survey": return <Survey />;
    case "/quality": return <Quality />;
    case "/monitoring": return <Monitoring />;
    case "/demo": return <DemoControl />;
    default: return <Login />;
  }
}
