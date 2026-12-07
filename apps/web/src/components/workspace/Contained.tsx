'use client';

import { Component, type ReactNode } from 'react';

interface Props {
  /** What is drawn: when it changes, the children get another try. */
  resetKey: unknown;
  fallback: ReactNode;
  children: ReactNode;
}

/** Shows `fallback` in place of what fails to render, until `resetKey` changes: the rest of the page stays up. */
export class Contained extends Component<Props, { failed: boolean; resetKey: unknown }> {
  override state = { failed: false, resetKey: this.props.resetKey };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  static getDerivedStateFromProps(props: Props, state: { resetKey: unknown }) {
    return Object.is(props.resetKey, state.resetKey) ? null : { failed: false, resetKey: props.resetKey };
  }

  override render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}
