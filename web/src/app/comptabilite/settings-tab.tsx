import { requestJson } from "../request-json";
import CsvImport from "./csv-import";
import type { Category, Entry, Ledger } from "./ledger-types";
import TaxProfile from "./tax-profile";

/** @param yearEntries every entry of the year, whatever the property shown */
export default function SettingsTab({ yearEntries, ledger }: { yearEntries: Entry[]; ledger: Ledger }) {
  return <>
    <TaxProfile key={ledger.buildingId} ledger={ledger} />
    <Categories ledger={ledger} />
    <CsvImport yearEntries={yearEntries} ledger={ledger} />
  </>;
}

function Categories({ ledger: { categories, workspaceId, busy, run } }: { ledger: Ledger }) {
  return <section className="ledger-panel" aria-labelledby="categories-title">
    <h2 id="categories-title">Catégories comptables</h2>
    <p>Elles servent à classer vos recettes et vos dépenses. Ce classement n’est pas une validation fiscale.</p>
    {categories.length ? <ul>{categories.map((category) => <li key={`${category.entryType}-${category.code}`}>{category.label}, {category.entryType === "income" ? "recette" : "dépense"} <small>({category.code})</small></li>)}</ul> : <p>Aucune catégorie créée pour cet espace.</p>}
    <details>
      <summary>Ajouter une catégorie</summary>
      <form className="ledger-bar" onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const data = new FormData(form);
        run(async () => {
          await requestJson<Category>("/api/accounting/categories", "POST", {
            workspaceId, code: String(data.get("categoryCode")), label: String(data.get("categoryLabel")), entryType: String(data.get("categoryType")),
          });
          form.reset();
          return "Catégorie ajoutée.";
        });
      }}>
        <label>Code stable<input name="categoryCode" required maxLength={80} pattern="[A-Za-z0-9_\-]+" /></label>
        <label>Nom affiché<input name="categoryLabel" required maxLength={120} /></label>
        <label>Type<select name="categoryType" defaultValue="expense"><option value="expense">Dépense</option><option value="income">Recette</option></select></label>
        <button disabled={busy}>Ajouter la catégorie</button>
      </form>
    </details>
  </section>;
}
