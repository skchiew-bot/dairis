import { usePath } from "./router";
import { UiKit } from "./ui/UiKit";
import { Login } from "./screens/Login";
import { Survey } from "./screens/survey/Survey";
import { Quality } from "./screens/quality/Quality";
import { GoldCases } from "./screens/goldcases/GoldCases";
import { useSession } from "./api/session";
import { Settings } from "./screens/settings/Settings";
import { Workbench } from "./screens/workbench/Workbench";

export function App() {
  const path = usePath();
  const session = useSession();
  // Switching the demo user signs in again: remount so every screen reloads for the new person.
  // Every screen serves the session's own world: the API scopes each route to it.
  return <div key={session?.token ?? "signed-out"}>{screen(path)}</div>;
}

function screen(path: string) {
  if (path.startsWith("/gold-cases")) return <GoldCases path={path} />;
  switch (path) {
    case "/ui-kit": return <UiKit />;
    case "/workbench": return <Workbench />;
    case "/settings": return <Settings />;
    case "/survey": return <Survey />;
    case "/quality": return <Quality />;
    default: return <Login />;
  }
}
