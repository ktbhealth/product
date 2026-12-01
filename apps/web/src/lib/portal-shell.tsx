import { Fragment, type ComponentType } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { LogOutIcon } from "lucide-react";

import {
	Breadcrumb,
	BreadcrumbItem,
	BreadcrumbLink,
	BreadcrumbList,
	BreadcrumbPage,
	BreadcrumbSeparator,
} from "@physal/framework/ui/components/breadcrumb";
import { sliceMessages } from "@physal/framework/i18n";
import { appMessage } from "#/lib/i18n.ts";
import type { PageI18nSlice, PanelSidebarItem } from "@physal/framework/kernel";
import type { PortalShellFrameProps } from "@physal/framework/app-host/client";

import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@physal/framework/ui/components/select";
import {
	Sidebar,
	SidebarContent,
	SidebarFooter,
	SidebarGroup,
	SidebarGroupContent,
	SidebarGroupLabel,
	SidebarHeader,
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
	SidebarProvider,
} from "@physal/framework/ui/components/sidebar";

/**
 * App-bound portal shell — a fork of `@physal/framework/portal`'s
 * PortalShell that adds the PL-023 `PanelSidebarItem.badge` slot
 * (pending-review count pill on the clinical "Review" entry). The
 * framework shell has no badge rendering and the framework is a pinned
 * git dep, so the variant lives at the composition root; everything
 * else mirrors upstream 1:1 — keep it in sync when physal revs.
 *
 * `portalMessages`/`I18N_NAMESPACE` are not exported through the
 * framework's package map, so the four chrome fallbacks are mirrored
 * here (the DB catalog slice still wins via sliceMessages).
 */

interface PortalMessages {
	readonly switcherLabel: string;
	readonly overview: string;
	readonly signOut: string;
	readonly userFallback: string;
}

const SHELL_MESSAGES: Record<string, PortalMessages> = {
	en: {
		switcherLabel: "Switch portal",
		overview: "Overview",
		signOut: "Sign out",
		userFallback: "account",
	},
	"pt-BR": {
		switcherLabel: "Trocar de portal",
		overview: "Visão geral",
		signOut: "Sair",
		userFallback: "conta",
	},
	es: {
		switcherLabel: "Cambiar de portal",
		overview: "Visión general",
		signOut: "Cerrar sesión",
		userFallback: "cuenta",
	},
};

const portalMessages = (locale: string): PortalMessages =>
	SHELL_MESSAGES[locale] ?? SHELL_MESSAGES.en;

const I18N_NAMESPACE = "portal";

/** KTB extension on the framework item — see the module augmentation
 * in plugins/clinician (PanelSidebarItem.badge). */
type SidebarItemWithBadge = PanelSidebarItem & {
	readonly badge?: ComponentType<{
		readonly locale?: string;
		readonly i18n?: PageI18nSlice;
	}>;
};

const isItemActive = (pathname: string, item: PanelSidebarItem) =>
	item.exact ? pathname === item.to : pathname === item.to || pathname.startsWith(`${item.to}/`);

export function PortalShell({
	instance,
	items,
	pathname,
	headerActions,
	brand,
	banner,
	themeCss,
	i18n,
	locale = "en",
	userEmail,
	portals,
	onSignOut,
	children,
}: PortalShellFrameProps) {
	const t = sliceMessages(i18n, I18N_NAMESPACE, portalMessages(locale));
	const navigate = useNavigate();
	// Group sidebar items by their `group` label, preserving the
	// flattened topo order — groups order by first appearance, with the
	// ungrouped section pinned to the top.
	const groups = new Map<string, PanelSidebarItem[]>();
	for (const item of items) {
		const key = item.group ?? "";
		const list = groups.get(key) ?? [];
		list.push(item);
		groups.set(key, list);
	}
	const orderedGroups = [...groups.entries()].sort(
		([a], [b]) => Number(a !== "") - Number(b !== ""),
	);
	// Breadcrumb trail: instance root → deepest matching sidebar item →
	// remaining path segments (humanized). The last crumb renders as the
	// current page; everything before it links.
	const anchor = items
		.filter((i) => isItemActive(pathname, i) && i.to !== instance.basePath)
		.sort((a, b) => b.to.length - a.to.length)[0];
	// The instance label and the path-derived crumbs ("new", "edit") are
	// plugin/URL data, not catalog copy — resolve both through `app.*`
	// keys, falling back to the raw value for ids and unknown segments.
	const portalLabel = (p: { readonly id: string; readonly label: string }) =>
		appMessage(i18n, `portal_label_${p.id}`, p.label);
	const instanceLabel = portalLabel(instance);
	const crumbs: { label: string; to?: string }[] = [
		{ label: instanceLabel, to: instance.basePath },
	];
	if (pathname === instance.basePath) {
		crumbs.push({ label: t.overview });
	} else {
		const base = anchor?.to ?? instance.basePath;
		if (anchor !== undefined) {
			crumbs.push({ label: anchor.label, to: anchor.to });
		}
		const rest = pathname.slice(base.length).split("/").filter(Boolean);
		if (rest.length === 0 && anchor === undefined) {
			crumbs.push({ label: t.overview });
		}
		rest.forEach((seg, i) => {
			crumbs.push({
				label: appMessage(i18n, `crumb_${seg}`, seg.charAt(0).toUpperCase() + seg.slice(1)),
				to: `${base}/${rest.slice(0, i + 1).join("/")}`,
			});
		});
	}
	return (
		<SidebarProvider className="h-dvh min-h-0">
			{/* Exactly one theme style block per portal page:
			    :root + .dark overrides resolved server-side by the route
			    loader. .dark stays user-preference driven — the block only
			    redefines the custom properties inside it. */}
			{themeCss !== undefined && themeCss !== null && themeCss !== "" ? (
				<style dangerouslySetInnerHTML={{ __html: themeCss }} />
			) : null}
			<Sidebar collapsible="none" className="border-sidebar-border border-r">
				<SidebarHeader>
					<div className="flex items-center gap-2 px-2 pt-1">
						{/* Fixed-height brand slot: brand content
						    (logo/wordmark) must size itself — never intrinsic
						    image size — so a theme swap can't shift layout.
						    Empty when the theme carries no brand; the
						    instance badge stays host-owned either way. */}
						<div className="flex h-6 min-w-0 items-center overflow-hidden">{brand}</div>
						<span className="rounded border border-sidebar-border px-1 py-0.5 text-[10px] text-muted-foreground uppercase">
							{instanceLabel}
						</span>
					</div>
				</SidebarHeader>
				<SidebarContent>
					{orderedGroups.map(([name, groupItems]) => (
						<SidebarGroup key={name || "__default__"}>
							{name ? (
								<SidebarGroupLabel className="text-[10px] tracking-widest uppercase">
									{name}
								</SidebarGroupLabel>
							) : null}
							<SidebarGroupContent>
								<SidebarMenu>
									{groupItems.map((item) => {
										const Badge = (item as SidebarItemWithBadge).badge;
										return (
											<SidebarMenuItem key={item.to}>
												<SidebarMenuButton
													render={<Link to={item.to} />}
													isActive={isItemActive(pathname, item)}
												>
													{item.icon ? <item.icon /> : null}
													<span>{item.label}</span>
													{Badge ? (
														<span className="ml-auto">
															<Badge locale={locale} i18n={i18n} />
														</span>
													) : null}
												</SidebarMenuButton>
											</SidebarMenuItem>
										);
									})}
								</SidebarMenu>
							</SidebarGroupContent>
						</SidebarGroup>
					))}
				</SidebarContent>
				<SidebarFooter>
					<div className="flex items-center justify-between gap-2 px-2 pb-1">
						<span className="truncate text-[11px] text-muted-foreground">
							{userEmail ?? t.userFallback}
						</span>
						<button
							type="button"
							className="rounded p-1 text-muted-foreground transition hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
							title={t.signOut}
							onClick={() => void onSignOut()}
						>
							<LogOutIcon className="size-3.5" />
						</button>
					</div>
					{portals !== undefined && portals.length > 1 ? (
						<div className="px-2 pb-2">
							<Select
								items={portals.map((p) => ({ value: p.id, label: portalLabel(p) }))}
								value={instance.id}
								onValueChange={(v) => {
									const target = portals.find((p) => p.id === v);
									if (target !== undefined) void navigate({ to: target.basePath });
								}}
							>
								<SelectTrigger aria-label={t.switcherLabel} size="sm" className="w-full">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									{portals.map((p) => (
										<SelectItem key={p.id} value={p.id}>
											{portalLabel(p)}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						</div>
					) : null}
				</SidebarFooter>
			</Sidebar>
			<div className="flex min-w-0 flex-1 flex-col">
				{banner}
				<header className="flex h-11 shrink-0 items-center gap-3 border-b border-border px-4">
					<Breadcrumb className="text-xs">
						<BreadcrumbList>
							{crumbs.map((crumb, i) => (
								<Fragment key={crumb.to ?? crumb.label}>
									{i > 0 ? <BreadcrumbSeparator /> : null}
									<BreadcrumbItem>
										{crumb.to !== undefined && i < crumbs.length - 1 ? (
											<BreadcrumbLink render={<Link to={crumb.to} />}>{crumb.label}</BreadcrumbLink>
										) : (
											<BreadcrumbPage>{crumb.label}</BreadcrumbPage>
										)}
									</BreadcrumbItem>
								</Fragment>
							))}
						</BreadcrumbList>
					</Breadcrumb>
					<div className="ml-auto flex items-center gap-2">{headerActions}</div>
				</header>
				<main className="min-h-0 flex-1 overflow-auto p-4">{children}</main>
			</div>
		</SidebarProvider>
	);
}
