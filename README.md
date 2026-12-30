# tether

Tether is an integration that lets y/cs apps share data with each other.

Example: Yalies showing your CourseTable friends.

```mermaid
sequenceDiagram
    participant S as Student
    participant A as Yalies
    participant T as Tether
    participant C as CourseTable
    A->>S: Connect CourseTable
    S->>T: Sign in with Yale, click Allow
    T->>A: One-time code
    A->>T: Code and API key
    T->>A: Token for this student
    A->>T: Get friends
    T->>C: Signed request
    C->>T: Friends
    T->>A: Friends
```

## Getting started

To try Tether, run `bun install && bun run demo`, then open http://localhost:4002.

To add an app, run `bun run keygen <id>` and open a pull request.
[The Yalies example](examples/yalies.ts) might be helpful.

All requests are signed by Tether, and apps are responsible for checking this signature.
