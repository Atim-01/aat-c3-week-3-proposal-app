import { sectionView } from "@/lib/proposals/canonical-sections";
import { bodyBlocks, type BodyBlock } from "@/lib/proposals/body-blocks";

function Blocks({ blocks }: { blocks: BodyBlock[] }) {
  return <>{blocks.map((block, index) => {
    if (block.type === "heading") return <h4 key={index}>{block.text}</h4>;
    if (block.type === "paragraph") return <p key={index}>{block.text}</p>;
    const items = block.items.map((item, itemIndex) => <li key={itemIndex}>{item}</li>);
    return block.ordered ? <ol key={index} start={block.start}>{items}</ol> : <ul key={index}>{items}</ul>;
  })}</>;
}

/** Plain section text, for example an AI reply or an earlier section version. */
export function FormattedText({ body }: { body: string }) {
  return <div className="section-content"><Blocks blocks={bodyBlocks(body)} /></div>;
}

/** Read-only proposal content, identical in the editor, previews and review. */
export function SectionContent({ sectionKey, body, commercial }: { sectionKey: string; body: string; commercial?: unknown }) {
  const content = sectionView(sectionKey, body, commercial);
  if (content.type === "text") return <div className="section-content"><Blocks blocks={content.blocks} /></div>;
  if (content.type === "investment") {
    const { rows, adjustments, total, notes } = content.view;
    const quantities = rows.some((row) => row.quantity > 1);
    const span = quantities ? 3 : 1;
    return <div className="section-content">
      {total ? <div className="table-scroll"><table className="proposal-table">
        {rows.length ? <thead><tr><th scope="col">Item</th>{quantities ? <><th scope="col" className="is-number">Qty</th><th scope="col" className="is-number">Unit price</th></> : null}<th scope="col" className="is-number">Amount</th></tr></thead> : null}
        <tbody>{rows.map((row, index) => <tr key={index}><td>{row.label}</td>{quantities ? <><td className="is-number">{row.quantity}</td><td className="is-number">{row.unit}</td></> : null}<td className="is-number">{row.amount}</td></tr>)}</tbody>
        <tfoot>
          {adjustments.map((row) => <tr key={row.label}><td colSpan={span}>{row.label}</td><td className="is-number">{row.amount}</td></tr>)}
          <tr className="is-total"><th scope="row" colSpan={span}>{total.label}</th><td className="is-number">{total.amount}</td></tr>
        </tfoot>
      </table></div> : null}
      {notes.map((note) => <p key={note} className="section-note">{note}</p>)}
    </div>;
  }
  const { milestones, conditions, missing } = content.view;
  const amounts = milestones.some((item) => item.amount);
  return <div className="section-content">
    {milestones.length ? <><h4>Payment schedule</h4><div className="table-scroll"><table className="proposal-table">
      <thead><tr><th scope="col">Milestone</th><th scope="col" className="is-number">Share</th>{amounts ? <th scope="col" className="is-number">Amount</th> : null}</tr></thead>
      <tbody>{milestones.map((item, index) => <tr key={index}><td>{item.label}</td><td className="is-number">{item.percent}%</td>{amounts ? <td className="is-number">{item.amount}</td> : null}</tr>)}</tbody>
    </table></div></> : null}
    {conditions.length ? <><h4>Commercial conditions</h4><ul>{conditions.map((item) => <li key={item}>{item}</li>)}</ul></> : null}
    {missing.map((item) => <p key={item} className="section-note">{item}</p>)}
  </div>;
}
