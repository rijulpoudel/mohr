// The server marks the private app shell before React starts. Django enforces
// owner access independently of this presentation hint.
export const privatePilot =
  document.head.querySelector('meta[name="mohr-private-pilot"][content="true"]') !== null
