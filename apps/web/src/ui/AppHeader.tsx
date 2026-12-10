import type { ReactNode } from "react";
import daisyLogo from "../brand/logos/Daisy_Logo_White_Transparent.svg";

type Props = { children?: ReactNode; nav?: ReactNode };

/** Dark global header with the white Daisy logo at 33 px, sized by height only. Airis is not in the header: the Workbench shows it at the top of the Airis column. `children` fill the right side. */
export function AppHeader({ children, nav }: Props) {
  return (
    <header className="on-dark app-header" style={{ background: "var(--chrome)", color: "var(--on-chrome)", borderBottom: "1px solid var(--chrome-line)", padding: "8px 16px", display: "flex", alignItems: "center", flexWrap: "wrap", minHeight: 60, boxSizing: "border-box" }}>
      <img src={daisyLogo} alt="Daisy" style={{ height: 33, width: "auto", flex: "none", marginRight: 10 }} />
      {nav}
      <span style={{ flex: 1 }} />
      {children}
    </header>
  );
}
