export type Notice = { kind: "success" | "error"; text: string };

/** The outcomes of a batch, one per item: the successes are announced together, each failure on its own. */
export default function NoticeList({ notices }: { notices: Notice[] }) {
  const successes = notices.filter((notice) => notice.kind === "success");
  return <>
    {successes.length > 0 && <div role="status">{successes.map((notice, index) => <p key={index}>{notice.text}</p>)}</div>}
    {notices.filter((notice) => notice.kind === "error").map((notice, index) => <p key={index} role="alert" className="ledger-error">{notice.text}</p>)}
  </>;
}
