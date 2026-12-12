import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { TablePagination } from '../../src/components/common/TablePagination';

type Props = Parameters<typeof TablePagination>[0];

function renderPagination(overrides: Partial<Props> = {}) {
  const props: Props = {
    page: 3,
    totalPages: 10,
    hasNext: true,
    limit: 10,
    showingFrom: 21,
    showingTo: 30,
    total: 95,
    resourceLabel: 'users',
    loading: false,
    onPageChange: vi.fn(),
    onLimitChange: vi.fn(),
    ...overrides,
  };
  return { ...render(<TablePagination {...props} />), props };
}

const prev = () => screen.getByLabelText('Go to previous page');
const next = () => screen.getByLabelText('Go to next page');
const pageLink = (n: number) =>
  within(screen.getByRole('navigation', { name: 'pagination' })).getByText(String(n), {
    selector: 'a',
  });

describe('TablePagination', () => {
  it('summarises the visible range', () => {
    renderPagination();
    expect(screen.getByText('Showing 21-30 of 95 users')).toBeTruthy();
  });

  it('renders page numbers with ellipses and marks the current page', () => {
    renderPagination({ page: 5 });

    const nav = screen.getByRole('navigation', { name: 'pagination' });
    const pages = within(nav)
      .getAllByRole('link')
      .map((a) => a.textContent?.trim())
      .filter((t) => /^\d+$/.test(t ?? ''));
    expect(pages).toEqual(['1', '4', '5', '6', '10']);
    expect(pageLink(5).getAttribute('aria-current')).toBe('page');
    expect(pageLink(4).getAttribute('aria-current')).toBeNull();
  });

  it('moves to the previous, next and a specific page', () => {
    const { props } = renderPagination();

    fireEvent.click(prev());
    fireEvent.click(next());
    fireEvent.click(pageLink(10));

    expect(vi.mocked(props.onPageChange).mock.calls).toEqual([[2], [4], [10]]);
  });

  it('does not go before page 1', () => {
    const { props } = renderPagination({ page: 1, showingFrom: 1, showingTo: 10 });

    fireEvent.click(prev());

    expect(props.onPageChange).not.toHaveBeenCalled();
    expect(prev().className).toContain('pointer-events-none');
  });

  it('does not go past the last page when hasNext is false', () => {
    const { props } = renderPagination({ page: 10, hasNext: false });

    fireEvent.click(next());

    expect(props.onPageChange).not.toHaveBeenCalled();
    expect(next().className).toContain('pointer-events-none');
  });

  it('ignores every navigation click while loading', () => {
    const { props } = renderPagination({ loading: true });

    fireEvent.click(prev());
    fireEvent.click(next());
    fireEvent.click(pageLink(4));

    expect(props.onPageChange).not.toHaveBeenCalled();
    expect(prev().className).toContain('pointer-events-none');
    expect(next().className).toContain('pointer-events-none');
  });

  it('prevents the "#" links from navigating', () => {
    renderPagination();

    const event = new MouseEvent('click', { bubbles: true, cancelable: true });
    next().dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
  });

  it('shows the current page size and reports a new one as a number', async () => {
    // Radix Select relies on pointer-capture/scroll APIs jsdom lacks.
    Element.prototype.hasPointerCapture ??= () => false;
    Element.prototype.scrollIntoView ??= () => {};
    const { props } = renderPagination({ limit: 20 });

    const trigger = screen.getByRole('combobox');
    expect(trigger.textContent).toContain('20');

    await act(async () => {
      trigger.focus();
      fireEvent.keyDown(trigger, { key: 'Enter' });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('option', { name: '50' }));
    });

    expect(props.onLimitChange).toHaveBeenCalledWith(50);
  });
});
