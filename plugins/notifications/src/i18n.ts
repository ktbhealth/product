/**
 * Notifications plugin copy, one typed catalog per locale. Plugins cannot
 * import the host's Paraglide output (arch lint); the host injects the
 * active locale (header-action prop, `getLocale()` at event ingest) and
 * copy resolves here. A locale catalog must implement
 * `NotificationMessages` in full — a missing key is a type error, not
 * an English fallback at runtime.
 */

import { paramMessage } from "@physal/framework/i18n";
import {
	notificationIngestMessages,
	type NotificationIngestMessages,
} from "@physal/framework/notifications-port";

export const NOTIFICATION_LOCALES = ["en", "pt-BR", "es"] as const;
export type NotificationLocale = (typeof NOTIFICATION_LOCALES)[number];
export const BASE_LOCALE: NotificationLocale = "en";

/** Persisted titles/bodies come from @physal/notifications-port — producer
 * plugins resolve the same catalogs at ingest without importing this
 * plugin; the UI keys below stay local to the console surfaces. */
export interface NotificationMessages extends NotificationIngestMessages {
	readonly label: string;
	readonly unreadCount: (n: number) => string;
	readonly markAllRead: string;
	readonly empty: string;
	readonly markAsRead: (title: string) => string;
	/** /platform dashboard slot: the console-activity card contributed
	 * via portal.dashboard.sections. */
	readonly dashboard: {
		readonly consoleActivity: string;
		readonly unreadNotifications: string;
		readonly noNotifications: string;
	};
}

const en: NotificationMessages = {
	...notificationIngestMessages("en"),
	label: "Notifications",
	unreadCount: paramMessage("en", "{n} unread", ["n"]),
	markAllRead: "Mark all read",
	empty: "No notifications",
	markAsRead: paramMessage("en", 'Mark "{title}" as read', ["title"]),
	dashboard: {
		consoleActivity: "Console activity",
		unreadNotifications: "Unread notifications",
		noNotifications: "No notifications yet.",
	},
};

const ptBR: NotificationMessages = {
	...notificationIngestMessages("pt-BR"),
	label: "Notificações",
	unreadCount: paramMessage("pt-BR", "{n, plural, =1{{n} não lida} other{{n} não lidas}}", ["n"]),
	markAllRead: "Marcar todas como lidas",
	empty: "Nenhuma notificação",
	markAsRead: paramMessage("pt-BR", 'Marcar "{title}" como lida', ["title"]),
	dashboard: {
		consoleActivity: "Atividade do console",
		unreadNotifications: "Notificações não lidas",
		noNotifications: "Nenhuma notificação ainda.",
	},
};

const es: NotificationMessages = {
	...notificationIngestMessages("es"),
	label: "Notificaciones",
	unreadCount: paramMessage("es", "{n} sin leer", ["n"]),
	markAllRead: "Marcar todas como leídas",
	empty: "Ninguna notificación",
	markAsRead: paramMessage("es", 'Marcar "{title}" como leída', ["title"]),
	dashboard: {
		consoleActivity: "Actividad de la consola",
		unreadNotifications: "Notificaciones no leídas",
		noNotifications: "Ninguna notificación aún.",
	},
};

const CATALOGS: Record<NotificationLocale, NotificationMessages> = {
	en,
	"pt-BR": ptBR,
	es,
};

export const isNotificationLocale = (locale: string): locale is NotificationLocale =>
	(NOTIFICATION_LOCALES as readonly string[]).includes(locale);

/** Catalog for a locale tag; unknown tags get the base locale. */
export const notificationMessages = (locale: string): NotificationMessages =>
	CATALOGS[isNotificationLocale(locale) ? locale : BASE_LOCALE];

/** DB namespace this catalog imports into. */
export const I18N_NAMESPACE = "notifications";

/** Locale→catalog accessor the baseline importer discovers. */
export const i18nMessagesFor = (locale: string): NotificationMessages =>
	notificationMessages(locale);
