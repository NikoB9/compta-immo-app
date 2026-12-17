export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { startCopyTimer } = await import("@/server/onedrive/copy-run");
  startCopyTimer();
}
