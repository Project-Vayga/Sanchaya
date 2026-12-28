const config = {
  appId: 'in.sutra.vayga.sanchaya',
  appName: 'Sanchaya',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
    cleartext: false,
  },
  android: {
    backgroundColor: '#FAF8F3',
    allowMixedContent: true,
  },
  plugins: {
    CapacitorHttp: {
      enabled: false,
    },
  },
  ios: {
    contentInset: 'automatic',
  },
};

export default config;
