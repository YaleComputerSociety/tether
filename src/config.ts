import { endpoints, type Registry } from './registry.ts';

// Production settings that are not secret. Changing one is a pull request, and it
// goes live when merged. Secrets come from the environment.
export const publicUrl = 'https://tether.yalies.io';
export const yaliesUrl = 'https://api.yalies.io';

export const registry: Registry = {
  providers: { coursetable: 'https://api.coursetable.com' },
  endpoints,
  // Create a key for a new app with `bun run keygen <id>`.
  apps: {
    yalies: {
      name: 'Yalies',
      // SHA-256 of the random key in Secret Manager, tether-yalies-api-key.
      keyHash:
        '10ecd461bb2ec121fdb38499d06d6b608277ee3e6ec9857c675e43acebafcfbf',
      endpoints: [
        'coursetable/friends',
        'coursetable/worksheet',
        'coursetable/wishlist',
      ],
    },
  },
};
