import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

function App() {
  // Placeholder for the vertical timeline (newest generations on top).
  return <h1>shotlog</h1>;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
