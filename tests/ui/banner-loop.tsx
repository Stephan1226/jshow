import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { JshowDemoVideo } from "@/components/ui/JshowDemoVideo";
import "@/index.css";

createRoot(document.getElementById("root")!).render(
	<StrictMode>
		<JshowDemoVideo />
	</StrictMode>,
);
