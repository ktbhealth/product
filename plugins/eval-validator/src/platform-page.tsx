import type { PanelPageContext } from "@physal/framework/kernel";

import type { CohortSummary } from "./index.ts";
import { EvalValidatorPage as View } from "./views/EvalValidatorPage.tsx";

/**
 * `panel.pages` component for /platform/eval: the host
 * dispatcher hands the loader Effect's result as `data`; this wrapper
 * narrows it into the view's props (the permission gate already ran in
 * the page `guard` and inside the service). `ctx.locale` feeds the
 * view's catalog.
 */
export function EvalValidatorPage({ data, ctx }: { data: unknown; ctx: PanelPageContext }) {
	return (
		<View
			cohorts={Array.isArray(data) ? (data as CohortSummary[]) : []}
			i18n={ctx.i18n}
			locale={ctx.locale}
		/>
	);
}
