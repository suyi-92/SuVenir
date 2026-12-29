import {Component, type PropsWithChildren} from 'react';
import {Button} from '@sukit/primitives';

export class StartupBoundary extends Component<PropsWithChildren> {
  state = {failed: false};

  static getDerivedStateFromError() {
    return {failed: true};
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="wifi-shell" role="alert">
        <h1>SuWifi 界面加载失败</h1>
        <Button onClick={() => window.location.reload()}>重新加载窗口</Button>
      </main>
    );
  }
}
