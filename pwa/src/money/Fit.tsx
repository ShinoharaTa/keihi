// グラフを置く枠。置いた幅を測って中身に渡し、SVG を実寸で描かせる（viewBox を引き伸ばさないので、PC でも文字が 12px のまま）。
import { Component, type ComponentChildren } from 'preact';

type Props = { base: number; children: (w: number) => ComponentChildren };

export class Fit extends Component<Props, { w: number }> {
  ro: ResizeObserver | null = null;
  constructor(p: Props) {
    super(p);
    this.state = { w: p.base };
  }
  watch = (el: HTMLElement | null) => {
    this.ro?.disconnect();
    if (!el) return;
    const put = () => {
      const w = Math.floor(el.clientWidth);
      if (w > 0 && w !== this.state.w) this.setState({ w });
    };
    put();
    this.ro = new ResizeObserver(put);
    this.ro.observe(el);
  };
  render() {
    return (
      <div class="fit" ref={this.watch}>
        {this.props.children(this.state.w)}
      </div>
    );
  }
}
