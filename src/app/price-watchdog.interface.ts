export interface PriceWatchdogTask {
  url: string;
  expectedPrice: number;
  currency: string;
  cssSelector: string;
  platformName: string;
}

export interface PriceWatchdogResponse {
  url: string;
  expectedPrice: number;
  currentPrice: number;
  status: 'match' | 'changed' | 'error';
  message: string;
}
