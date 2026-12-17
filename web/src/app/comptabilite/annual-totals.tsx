import { summarizeYear } from "../../../../packages/domain/src/annual-totals.js";
import { formatEuroCents } from "../../../../packages/domain/src/money.js";

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** @param propertyName missing when a single property is shown, because its breakdown would repeat the totals */
export default function AnnualTotals({ title, entries, propertyName }: {
  title: string; entries: Parameters<typeof summarizeYear>[0]; propertyName?: (buildingRef: string | null) => string;
}) {
  const { total, administrative, byCategory, byProperty, toReviewCount, excludedCount } = summarizeYear(entries);
  const counted = entries.length - excludedCount;
  return <section className="ledger-panel" aria-labelledby="totals-title">
    <h2 id="totals-title">{title}</h2>
    <dl className="totals">
      {([["Recettes", "incomeCents"], ["Dépenses", "expenseCents"], ["Solde", "balanceCents"]] as const).map(([label, key]) => <div key={key}>
        <dt>{label}</dt>
        <dd><strong>{formatEuroCents(total[key])}</strong><small>Part administrative : {formatEuroCents(administrative[key])}</small></dd>
      </div>)}
      <div>
        <dt>À vérifier</dt>
        <dd><strong>{toReviewCount}</strong><small>sur {plural(counted, "écriture comptée", "écritures comptées")}</small></dd>
      </div>
    </dl>
    {excludedCount > 0 && <p>{excludedCount === 1 ? "1 écriture exclue n’est pas comptée" : `${excludedCount} écritures exclues ne sont pas comptées`} dans ces totaux.</p>}
    {counted > 0 && <details>
      <summary>Détail par catégorie{propertyName ? " et par bien" : ""}</summary>
      <div className="totals-detail">
        <table>
          <caption>Par catégorie</caption>
          <thead><tr><th scope="col">Catégorie</th><th scope="col">Total</th><th scope="col">Part administrative</th></tr></thead>
          <tbody>{byCategory.map((group) => <tr key={`${group.entryType}-${group.code}`}>
            <th scope="row">{group.label ?? "Non classées"} <small>{group.entryType === "income" ? "recettes" : "dépenses"}, {plural(group.count, "écriture", "écritures")}</small></th>
            <td>{formatEuroCents(group.totalCents)}</td><td>{formatEuroCents(group.administrativeCents)}</td>
          </tr>)}</tbody>
        </table>
        {propertyName && <table>
          <caption>Par bien</caption>
          <thead><tr><th scope="col">Bien</th><th scope="col">Recettes</th><th scope="col">Dépenses</th><th scope="col">Solde</th></tr></thead>
          <tbody>{byProperty.map((group) => <tr key={group.buildingRef}>
            <th scope="row">{propertyName(group.buildingRef)}</th>
            <td>{formatEuroCents(group.incomeCents)}</td><td>{formatEuroCents(group.expenseCents)}</td><td>{formatEuroCents(group.balanceCents)}</td>
          </tr>)}</tbody>
        </table>}
      </div>
      <p>Ces totaux additionnent les écritures du registre. Ils n’indiquent pas ce qui est déductible.</p>
    </details>}
  </section>;
}
