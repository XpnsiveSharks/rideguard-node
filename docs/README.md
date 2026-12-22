# Backend documentation

Start with the guide for the area being changed. Repository rules live in
[AGENTS.md](../AGENTS.md); setup and branch conventions live in
[CONTRIBUTING.md](../CONTRIBUTING.md).

## Workflow and shared behavior

| Area | Guides |
| --- | --- |
| Agent tasks and handoff | [Agent workflow](agent-workflow.md) |
| Tests, build and deployment checks | [Deployment checklist](deployment-checklist.md) |
| Setup and new environment variables | [Environment](environment.md) |
| File placement and module boundaries | [Code organization](code-organization.md) |
| API response shape and messages | [Response messages](response-message.md) |
| Realtime clients and credentials | [Ably](ably.md) |
| Rate limits | [Throttler](throttler.md) |

## Feature contracts

| Area | Guides |
| --- | --- |
| Authentication, profile and account lifecycle | [Auth/profile routes](v1-auth-profile-routes.md), [MPIN integration](mpin-integration.md) |
| Cameras, devices and hardware presence | [Device routes](v1-device-routes.md), [Button presence](BUTTON_PRESENCE.md) |
| Alerts and notifications | [Alert/notification routes](v1-alert-notification-routes.md), [Inference deduplication and cooldown](inference-alert-deduplication.md) |
| Authority alert listing | [Authority listing](authority-incident-listing.md) |
| Settings and auto-archive | [Settings routes](v1-settings-routes.md), [Auto-archive](auto-archive.md), [Alert location settings](alert-location-settings.md) |
| Emergency contacts | [Contacts API](api-emergency-contacts.md) |
| SOS activation and delivery | [SOS routes](v1-sos-routes.md), [Delivery worker](sos-delivery-worker.md), [Email delivery](sos-email-delivery.md) |

Postman collections live in [postman/](postman/). Check collection variables before
running requests; some requests send messages or change data.

Shared terminology, feature specs and tickets belong in the sibling
`RideGuard-Documentations` repository. Read the relevant spec/ticket there;
planned behavior may not yet exist in this checkout.

Add new backend guides to this index when introducing a contract or setup path.
