/** The place a project form records into. */
export type ProjectScope = { workspaceId: string; projectId: string };

/** Stores a file among the private documents of the project and returns its id. */
export async function uploadToProject(file: File, { workspaceId, projectId }: ProjectScope) {
  const response = await fetch("/api/documents", {
    method: "POST",
    headers: {
      "Content-Type": file.type || "application/octet-stream",
      "x-workspace-id": workspaceId,
      "x-project-id": projectId,
      "x-document-filename": encodeURIComponent(file.name),
    },
    body: file,
    cache: "no-store",
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Le document n’a pas été ajouté.");
  return result.id as string;
}
