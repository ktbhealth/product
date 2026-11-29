import { createElement, type ReactNode } from "react";

import type { Plugin } from "@physal/framework/kernel";
import { ConsultationsDashboardContext } from "@ktb/consultations/context";
import { adminListAudioJobsFn, adminListConsultationsFn } from "@ktb/consultations/fns";
import { JobsDataContext, jobsFromAudioRows } from "@ktb/jobs";
import {
	NotificationsActionsContext,
	NotificationsDataContext,
	NotificationsUnreadContext,
	type NotificationsActions,
} from "@physal/framework/notifications";
import {
	countMyUnreadNotificationsFn,
	listMyNotificationsFn,
	markAllMyNotificationsReadFn,
	markMyNotificationsReadFn,
} from "@physal/framework/notifications/fns";
import { PatientsDashboardContext } from "@ktb/patients/context";
import { adminListPatientsFn } from "@ktb/patients/fns";

import {
	enabledIdSet,
	packageLive,
	packagePresent,
	type PluginStatesResult,
} from "#/lib/registry.ts";

/**
 * /platform dashboard feeds: the loader data and the React context
 * providers the console shell wires for plugin-contributed dashboard
 * sections (portal.dashboard.* chrome). Both halves are
 * registry-driven — a feed is one PLATFORM_FEEDS entry (loader) plus
 * one PLATFORM_SHELL_BINDINGS entry (providers) — so adding a feed
 * never means editing platform-dispatch.tsx.
 *
 * Gates stay package-granular (`pkg` stamp), the same contract as
 * page/CQRS enablement: `pkg` must be LIVE (any member id enabled)
 * for the load to run; `present` lists packages that must merely be
 * REGISTERED (e.g. the jobs header plugin that surfaces the feed).
 */

/** Resolved feed values the loader returns and the shell providers
 * consume — flat loader-data keys, unchanged wire shape. */
export interface PlatformFeedBag {
	readonly audioJobs: unknown;
	readonly notifications: unknown;
	readonly consultations: unknown;
	readonly patients: unknown;
	readonly unreadCount: number | undefined;
}

interface PlatformFeedSpec {
	readonly id: keyof PlatformFeedBag;
	/** Package whose liveness gates the load. */
	readonly pkg: string;
	/** Packages that must be registered (presence, not liveness). */
	readonly present?: readonly string[];
	/** Value returned when the feed is gated off. */
	readonly empty: unknown;
	readonly load: () => Promise<unknown>;
}

const PLATFORM_FEEDS: readonly PlatformFeedSpec[] = [
	{
		id: "audioJobs",
		pkg: "consultations",
		present: ["jobs"],
		empty: [],
		load: () => adminListAudioJobsFn(),
	},
	{
		id: "notifications",
		pkg: "notifications",
		empty: [],
		load: () => listMyNotificationsFn(),
	},
	{
		id: "consultations",
		pkg: "consultations",
		empty: [],
		load: () => adminListConsultationsFn(),
	},
	{
		id: "patients",
		pkg: "patients",
		empty: [],
		load: () => adminListPatientsFn(),
	},
	{
		id: "unreadCount",
		pkg: "notifications",
		empty: undefined,
		load: () => countMyUnreadNotificationsFn(),
	},
];

/** Whether a feed's load runs: owning package live + every `present`
 * package registered. */
const platformFeedLive = (
	plugins: readonly Plugin[],
	enabled: ReadonlySet<string>,
	spec: PlatformFeedSpec,
): boolean =>
	packageLive(plugins, enabled, spec.pkg) &&
	(spec.present ?? []).every((pkg) => packagePresent(plugins, pkg));

/** Resolve every declared feed — gated-off feeds resolve to their
 * `empty` value without invoking the server fn (same contract the
 * dispatcher enforced inline). */
export const loadPlatformFeeds = async (
	plugins: readonly Plugin[],
	pluginStates: PluginStatesResult,
): Promise<PlatformFeedBag> => {
	const enabled = enabledIdSet(pluginStates);
	const values = await Promise.all(
		PLATFORM_FEEDS.map((spec) =>
			platformFeedLive(plugins, enabled, spec) ? spec.load() : Promise.resolve(spec.empty),
		),
	);
	return Object.fromEntries(
		PLATFORM_FEEDS.map((spec, index) => [spec.id, values[index]]),
	) as unknown as PlatformFeedBag;
};

export interface PlatformShellBindingArgs {
	readonly feeds: PlatformFeedBag;
	readonly locale: string;
	readonly plugins: readonly Plugin[];
	readonly children: ReactNode;
}

/** One context-provider layer around the console shell — ordered,
 * outermost first (same nesting the dispatcher hand-wired). */
export interface PlatformShellBinding {
	readonly id: string;
	readonly wrap: (args: PlatformShellBindingArgs) => ReactNode;
}

const notificationActions: NotificationsActions = {
	markRead: (ids) => markMyNotificationsReadFn({ data: [...ids] }),
	markAllRead: () => markAllMyNotificationsReadFn(),
};

export const PLATFORM_SHELL_BINDINGS: readonly PlatformShellBinding[] = [
	{
		id: "jobs",
		wrap: ({ feeds, locale, children }) =>
			createElement(
				JobsDataContext.Provider,
				{ value: jobsFromAudioRows(feeds.audioJobs as never, locale) },
				children,
			),
	},
	{
		id: "notifications",
		wrap: ({ feeds, plugins, children }) =>
			createElement(
				NotificationsDataContext.Provider,
				{ value: feeds.notifications as never },
				createElement(
					NotificationsUnreadContext.Provider,
					{ value: feeds.unreadCount },
					createElement(
						NotificationsActionsContext.Provider,
						{
							value: packagePresent(plugins, "notifications") ? notificationActions : null,
						},
						children,
					),
				),
			),
	},
	{
		id: "consultations",
		wrap: ({ feeds, children }) =>
			createElement(
				ConsultationsDashboardContext.Provider,
				{ value: feeds.consultations as never },
				children,
			),
	},
	{
		id: "patients",
		wrap: ({ feeds, children }) =>
			createElement(
				PatientsDashboardContext.Provider,
				{ value: feeds.patients as never },
				children,
			),
	},
];

/** Nest `children` inside every binding's provider, in order. */
export const wrapPlatformShell = (
	bindings: readonly PlatformShellBinding[],
	args: Omit<PlatformShellBindingArgs, "children">,
	children: ReactNode,
): ReactNode =>
	bindings.reduceRight((acc, binding) => binding.wrap({ ...args, children: acc }), children);
