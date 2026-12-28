import { useEffect, useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import { fetchManifest, outlierCount, type Manifest } from "@/lib/manifest";
import { MIN_SAMPLE } from "@/lib/change-noise";
import { formatPeriod, formatPeriodDay } from "@/lib/data-dates";
import { METRICS } from "@/lib/metrics";
import { getStateName } from "@/lib/states";
import { TopBarShell } from "@/components/dashboard/TopBar";
import { useMapPresence } from "@/lib/map-presence";

interface Backtest {
  minimum_observations?: number;
  origins: { evaluation: number };
  coverage: { empirical_quantiles: Record<string, number> };
  mae_log_x100: Record<string, number>;
  naive_mae_log_x100: Record<string, number>;
}

type Noise = Manifest["noise"] & {
  tier_n_implied: number[];
  per_metric?: Record<string, { K: number }>;
};

interface Spatial {
  n: number;
  k_shipped: number;
  permutations: number;
  fdr_q: number;
  class_counts: Record<string, number>;
  max_neighbour_km?: number;
}

const HORIZONS = ["1", "3", "6", "12"];
const percent = (value: number) => `${Math.round(value * 100)}%`;
const list = (items: string[]) => items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

const DEFINITIONS: [metric: string, definition: string][] = [
  ["zhvi", "Zillow's estimate of the value of a typical home in the area."],
  ["median_sale_price", "The middle sale price: half of the homes sold for more and half for less."],
  ["median_ppsf", "The middle sale price per square foot."],
  ["median_list_price", "The middle asking price of homes newly listed for sale."],
  ["median_list_ppsf", "The middle asking price per square foot of homes newly listed for sale."],
  ["homes_sold", "Sales that closed during the period."],
  ["pending_sales", "Homes that went under contract during the period."],
  ["new_listings", "Homes listed for sale during the period."],
  ["active_listings", "Homes that were for sale at any time during the period."],
  ["inventory", "Homes still for sale on the last day of the period."],
  ["months_of_supply", "How long the current inventory would last at the current pace of sales."],
  ["median_dom", "The middle number of days between listing and going under contract."],
  ["sold_above_list", "The share of homes that sold for more than their original list price."],
  ["avg_sale_to_list_ratio", "The average sale price as a share of the list price. Above 100% means homes sold for more than asking."],
  ["off_market_in_two_weeks", "The share of homes that went under contract within two weeks of being listed."],
];

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="mb-10 scroll-mt-20">
      <h2 className="text-lg font-semibold mb-3 text-foreground">{title}</h2>
      <div className="space-y-3 text-sm leading-relaxed text-foreground/90">{children}</div>
    </section>
  );
}

function Detail({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="rounded-md border border-border bg-muted/30 px-3 py-2">
      <summary className="cursor-pointer text-sm font-medium text-foreground">{title}</summary>
      <div className="mt-3 space-y-3 text-muted-foreground">{children}</div>
    </details>
  );
}

function Table({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  const align = (column: number) => column === 0 ? "text-left" : "text-right";
  return (
    <div className="overflow-x-auto">
      <table className="text-sm tabular-nums border-collapse w-full">
        <thead>
          <tr>
            {head.map((cell, column) => (
              <th key={column} scope="col" className={`font-semibold border-b border-border px-3 py-1.5 ${align(column)}`}>{cell}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((cells, row) => (
            <tr key={row}>
              {cells.map((cell, column) => (
                <td key={column} className={`border-b border-border/50 px-3 py-1.5 ${align(column)}`}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Terms({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl>
      {items.map(([term, text]) => (
        <div key={term} className="grid sm:grid-cols-[13rem_1fr] gap-x-4 py-2 border-b border-border/50">
          <dt className="font-medium text-foreground">{term}</dt>
          <dd className="text-muted-foreground">{text}</dd>
        </div>
      ))}
    </dl>
  );
}

function Source({ href, children }: { href: string; children: ReactNode }) {
  return <a href={href} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">{children}</a>;
}

export default function Methodology() {
  const [mf, setMf] = useState<Manifest | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    fetchManifest().then(setMf).catch((e) => setErr(String(e)));
    // A direct entry and a client-side visit both need the methodology canonical.
    const canonical = document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    const prevTitle = document.title;
    const prevHref = canonical?.href;
    document.title = "Methodology | Domapus";
    if (canonical) canonical.href = "https://jasperwchen.github.io/Domapus/methodology/";
    return () => {
      document.title = prevTitle;
      if (canonical && prevHref) canonical.href = prevHref;
    };
  }, []);

  const body = () => {
    if (err) return <p className="text-sm text-muted-foreground">Could not load: {err}</p>;
    if (!mf) return <p className="text-sm text-muted-foreground">Loading…</p>;
    return <Body mf={mf} />;
  };

  return (
    <div className="min-h-screen bg-dashboard-bg">
      <TopBarShell page="methodology" />
      <main className="max-w-3xl mx-auto px-6 py-10">
        <BackToMap className="mb-6" />
        {body()}
      </main>
    </div>
  );
}

function BackToMap({ className }: { className: string }) {
  const { search } = useLocation();
  const { alive } = useMapPresence();
  const cls = `inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground transition-colors ${className}`;
  const inner = <><ArrowLeft className="h-4 w-4" aria-hidden="true" />Back to map</>;
  // A cold map entry needs the early requests started by index.html.
  return alive
    ? <Link to={`/${search}`} className={cls}>{inner}</Link>
    : <a href={`${import.meta.env.BASE_URL}${search}`} className={cls}>{inner}</a>;
}

function Body({ mf }: { mf: Manifest }) {
  const noise = mf.noise as unknown as Noise;
  const spatial = mf.spatial as unknown as Spatial | undefined;
  const backtest = (mf.forecast as unknown as { backtest?: Backtest } | undefined)?.backtest;
  const outliers = outlierCount(mf);
  const { both = 0, redfin_only = 0, zhvi_only = 0, no_data = 0, no_sales_states = [] } = mf.coverage ?? {};
  const areas = both + redfin_only + zhvi_only + no_data;

  // The lowest tier also holds the ZIPs with no sale price, which have nothing to rate.
  const unrated = Object.values(noise.tiers).reduce((sum, n) => sum + n, 0) - noise.reporting_zips;
  const [fair, good, high] = noise.tier_n_implied;
  const labelsWhere = (test: (c: Manifest["classing"][string]) => boolean) => list(Object.entries(mf.classing)
    .filter(([metric, c]) => METRICS[metric] && test(c)).map(([metric]) => METRICS[metric].label));

  const sections: [id: string, title: string, content: ReactNode][] = [
    ["sources", "Data sources", <>
      <p>Domapus combines two public datasets, both updated monthly.</p>
      <Terms items={[
        ["Redfin", <>Home sales, listings, prices and days on market for single-family homes, condos, co-ops,
          townhouses and buildings with two to four units. ZIP code data covers a rolling three months,
          currently {formatPeriodDay(mf.redfin.period_begin)} to {formatPeriodDay(mf.redfin.period_end)}.{" "}
          <Source href="https://www.redfin.com/news/data-center/">Redfin Data Center</Source></>],
        ["Zillow", <>The Zillow Home Value Index (ZHVI), an estimate of the typical home value in each area. It covers
          single-family homes, condos and co-ops in the middle third of the market, and is smoothed and seasonally
          adjusted. The current month is {formatPeriod(mf.zhvi.period_end)}.{" "}
          <Source href="https://www.zillow.com/research/data/">Zillow Research</Source></>],
      ]} />
      <p>The two sources measure different things. Redfin&rsquo;s sale price describes the homes that sold. Zillow&rsquo;s
        index estimates what a typical home is worth, whether or not it sold.</p>
      {areas > 0 && <p>Of the {areas.toLocaleString()} ZIP codes on the map, {both.toLocaleString()} have data from both
        sources, {(redfin_only + zhvi_only).toLocaleString()} from one source and {no_data.toLocaleString()} from
        neither.{no_sales_states.length > 0 && <> Redfin does not currently publish sales data
          for {list(no_sales_states.map(state => getStateName(state) ?? state))}.</>}</p>}
    </>],

    ["metrics", "Metric definitions", <>
      <Terms items={DEFINITIONS.map(([metric, text]) => [METRICS[metric].label, text])} />
      <p>Year-over-year changes compare each value with the same period one year earlier. Prices and counts change in
        percent, shares in percentage points, days on market in days and months of supply in months. Month-over-month
        changes are shown for home values only, because Redfin&rsquo;s three-month periods overlap from one month to the
        next.</p>
    </>],

    ["colors", "Map colors", <>
      <p>Each metric is divided into {mf.classes} color groups. The cutoffs are recalculated with every update and shown
        in the legend, so the same color can stand for a different value from one month to the next. Gray means no data,
        not zero.</p>
      <Terms items={[
        ["Equal percentage steps", labelsWhere(c => c.scheme === "log_equal_p1_p99")],
        ["Equal numbers of ZIP codes", labelsWhere(c => c.scheme === "quantile")],
        ["Equal steps from 0% to 100%", labelsWhere(c => c.scheme === "equal_interval_0_100")],
      ]} />
      <p>For {labelsWhere(c => c.break_gate === "rankable")}, only ZIP codes with about {noise.rankable_n_implied} or
        more sales set the cutoffs, so a few unusual sales cannot shift the national scale. Every ZIP code with data is
        still colored.</p>
    </>],

    ["reliability", "Small samples", <>
      <p>Many ZIP codes have only a few sales in three months, and their numbers can move sharply from one update to the
        next. Domapus shows a margin of error for median sale price and days on market. The true value falls within that
        margin about two times out of three.</p>
      <Table head={["Reliability of median sale price", "Margin of error", "Typical sales", "ZIP codes"]} rows={[
        ["High", "Under 4%", `${high} or more`, noise.tiers["3"].toLocaleString()],
        ["Good", "4% to 6%", `${good} to ${high - 1}`, noise.tiers["2"].toLocaleString()],
        ["Fair", "6% to 10%", `${fair} to ${good - 1}`, noise.tiers["1"].toLocaleString()],
        ["Low", "10% or more", `Under ${fair}`, (noise.tiers["0"] - unrated).toLocaleString()],
        ["No sale price", "", "", unrated.toLocaleString()],
      ]} />
      <Terms items={[
        ["Very uncertain", `The value is based on fewer than ${MIN_SAMPLE} sales or listings.`],
        ["Gray change", `This period or the same period last year had fewer than ${MIN_SAMPLE} sales or listings.`],
        ...(mf.redfin.odd_values ? [["Exclamation mark", <>The value is far outside the normal range, such as a median of
          more than three years on the market. It is shown as reported, in gray, and left out of every
          calculation.</>] as [string, ReactNode]] : []),
      ]} />
      <Detail title="How the margin of error is calculated">
        <p>The margin is one standard error of the median, K / &radic;n, where n is the number of homes sold and K reflects
          how widely prices vary within a ZIP code. K is estimated from the data with each update by comparing every
          period with the periods three months before and after it, which share no sales. It is
          currently {noise.K.toFixed(2)} for median sale price
          {noise.per_metric?.median_dom && <> and {noise.per_metric.median_dom.K.toFixed(2)} for days on market</>}.</p>
      </Detail>
    </>],

    ...(backtest ? [["forecast", "Home value forecast", <>
      <p>The detail panel projects Zillow&rsquo;s typical home value over the next 12 months. The dashed line is the
        central estimate and the shaded band is the likely range. The forecast describes the area, not the price of an
        individual home.</p>
      <p>The forecast starts from each ZIP code&rsquo;s most recent growth and assumes it gradually returns to that ZIP
        code&rsquo;s average over the past three years.
        {backtest.minimum_observations && <> A ZIP code needs at least {backtest.minimum_observations} months of Zillow
          data to have one.</>}</p>
      <p>We tested the method from {backtest.origins.evaluation} past starting dates and compared each forecast with what
        happened.</p>
      <Table head={["Months ahead", "Actual value inside the 80% range", "Average error", "Average error if values stayed flat"]}
        rows={HORIZONS.map(h => [h, percent(backtest.coverage.empirical_quantiles[h]),
          `${backtest.mae_log_x100[h].toFixed(1)}%`, `${backtest.naive_mae_log_x100[h].toFixed(1)}%`])} />
      <p>The test uses Zillow&rsquo;s revised history, so errors at the time may have been larger. The forecast
        is a statistical projection, not investment advice.</p>
    </>] as [string, string, ReactNode]] : []),

    ...(spatial && outliers !== null ? [["outliers", "Price outliers", <>
      <p>Price outliers are ZIP codes where the median sale price differs sharply from the areas around them. The current
        update has {outliers.toLocaleString()}: {spatial.class_counts.LH} priced well below their surroundings
        and {spatial.class_counts.HL} priced well above.</p>
      <p>Each ZIP code is compared with its {spatial.k_shipped} nearest neighbors. Only ZIP codes with a margin of error
        under {percent(noise.rankable_rse)} are compared
        {spatial.max_neighbour_km && <>, and those whose neighbors are more than {spatial.max_neighbour_km} km away are
          left out</>}. That leaves {spatial.n.toLocaleString()} ZIP codes.</p>
      <Detail title="How outliers are identified">
        <p>We use local Moran&rsquo;s I on the logarithm of median sale price, tested against{" "}
          {spatial.permutations.toLocaleString()} random rearrangements, with the share of false positives held
          to {percent(spatial.fdr_q)}. A ZIP code that no longer qualifies keeps its label for one more month, so the
          labels do not flicker.</p>
      </Detail>
    </>] as [string, string, ReactNode]] : []),

    ["revisions", "Revisions", <>
      <p>Both sources revise past data. Redfin adjusts its most recent figures for sales that have not been recorded yet,
        then updates them as records arrive. Zillow recalculates its full index history every month. Each Domapus update
        replaces the full history, so past values can differ from those shown earlier.</p>
      <p>In May 2026, Redfin changed two definitions. The share of homes sold above list price is now measured against the
        original list price instead of the most recent one, and median list price now covers new listings instead of all
        active listings. Redfin applied both changes to its full history, so the charts here are consistent, but they
        differ from figures published before June 2026.</p>
    </>],

    ["limitations", "Limitations", <>
      <ul className="list-disc pl-5 space-y-2">
        <li>The data describes areas. It is not an appraisal of any individual home.</li>
        <li>Median prices are not adjusted for the size, age or condition of the homes sold. A median can change because
          different homes sold, not because values changed.</li>
        <li>The map uses Census ZIP Code Tabulation Areas, which approximate postal ZIP codes. ZIP codes used only for PO
          boxes or single buildings are not shown.</li>
        <li>Margins of error cover sample size only. They do not cover reporting delays or later revisions.</li>
      </ul>
    </>],
  ];

  return (
    <>
      <h1 className="text-2xl font-bold mb-2 text-foreground">Methodology</h1>
      <p className="text-sm text-muted-foreground mb-6 leading-relaxed">Where the numbers on Domapus come from, how they
        are calculated and how reliable they are.</p>

      <nav aria-label="Contents" className="mb-10 rounded-md border border-border bg-card px-4 py-3">
        <ul className="grid sm:grid-cols-2 gap-x-4 gap-y-1 text-sm">
          {sections.map(([id, title]) => (
            <li key={id}>
              <a href={`#${id}`} className="text-foreground/80 hover:text-foreground hover:underline">{title}</a>
            </li>
          ))}
        </ul>
      </nav>

      {sections.map(([id, title, content]) => <Section key={id} id={id} title={title}>{content}</Section>)}

      <p className="pt-4 border-t border-border text-xs text-muted-foreground">
        Updated {formatPeriodDay(mf.generated_utc.slice(0, 10))}</p>

      <BackToMap className="mt-6" />
    </>
  );
}
