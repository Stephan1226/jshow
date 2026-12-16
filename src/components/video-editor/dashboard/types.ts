import type { ProjectLibraryEntry } from "../ProjectBrowserDialog";
export type DashboardProps = {
	open: boolean;
	getProtectedSourcePaths?: () => string[];
	loading?: boolean;
	libraryError?: string | null;
	onRetryLibraryLoad?: () => Promise<void>;
	onOpenChange: (open: boolean) => void;
	entries: ProjectLibraryEntry[];
	onOpenProject: (path: string) => Promise<unknown>;
	onImportFile: () => Promise<void>;
	error: string | null;
	errorSource?: string;
	errorRecordingSource?: string;
	onLocateRecording?: () => void;
	locatingRecording?: boolean;
	onDeleteProjects: (
		paths: string[],
		options?: { includeSources?: boolean; protectedSources?: string[] },
	) => Promise<string[]>;
	onRenameProject: (path: string, name: string) => Promise<string>;
	initialSection?: "projects" | "settings";
	editorTitle?: string;
	headerLeftControlsPaddingClass?: string;
};
