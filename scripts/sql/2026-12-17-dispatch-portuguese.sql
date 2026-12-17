-- Dispatch: Portuguese as a third message language.
-- Additive and safe to re-run. Apply BEFORE deploying the code that reads
-- dispatch_broadcasts.body_pt (the engine selects every column).
-- drivers.language and dispatch_messages.language are plain text: "pt" needs no change.
-- Saved templates (dispatch_messaging.templates, JSON) pick up the default
-- Portuguese text until someone edits it in Automations.
alter table dispatch_broadcasts add column if not exists body_pt text;
