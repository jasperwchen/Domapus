import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MetricSelector, PAINTED_LABELS } from '../MetricSelector';
import { PAINTED_METRICS } from '@/lib/metrics';

describe('MetricSelector', () => {
  it('should display the currently selected metric', () => {
    render(<MetricSelector selectedMetric="median_ppsf" onMetricChange={vi.fn()} />);
    expect(screen.getByText('Median Price per Sq Ft')).toBeInTheDocument();
  });

  it('offers exactly the eight painted metric keys and labels', () => {
    expect(PAINTED_LABELS).toEqual({
      zhvi: 'Typical Home Value (ZHVI)',
      median_sale_price: 'Median Sale Price',
      median_ppsf: 'Median Price per Sq Ft',
      homes_sold: 'Homes Sold',
      active_listings: 'Active Listings',
      median_dom: 'Median Days on Market',
      sold_above_list: '% Sold Above List',
      months_of_supply: 'Months of Supply',
    });
  });

  it('carries no Redfin month-over-month key', () => {
    // Redfin publishes no MoM at ZIP level (0 non-null cells in 4,930,000 x 14).
    const withMom = Object.values(PAINTED_METRICS).filter((m) => m.momKey);
    expect(withMom.map((m) => m.key)).toEqual(['zhvi']);
  });
});
