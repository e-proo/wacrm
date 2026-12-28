-- Disposable fixture statistics only; never run this script on hosted data.
ANALYZE public.inbox_threads, public.conversations, public.contacts,
 public.profiles, public.messages, public.inbox_message_memberships,
 public.inbox_legacy_unread, public.whatsapp_channels, public.whatsapp_connections,
 public.whatsapp_channel_memberships, public.contact_tags, public.tags;
