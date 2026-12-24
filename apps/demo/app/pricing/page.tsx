const repairs = [
  { name: 'Puncture', what: 'A new tube, fitted while you wait', price: '€18' },
  { name: 'Brakes', what: 'New pads and cables, front and back', price: '€45' },
  { name: 'Gears', what: 'Cleaned, set and tested on the road', price: '€35' },
  { name: 'Full service', what: 'Brakes, gears, wheels, bearings and a wash', price: '€95' },
];

export default function Pricing() {
  return (
    <div className="wrap">
      <div className="head">
        <h1>What a repair costs</h1>
        <p className="soft">Work and standard parts are included.</p>
      </div>
      <table className="prices">
        <tbody>
          {repairs.map(({ name, what, price }) => (
            <tr key={name}>
              <th scope="row"><strong>{name}</strong><span className="soft">{what}</span></th>
              <td>{price}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="closing">Something else? Bring it in, and we will tell you what it costs.</p>
    </div>
  );
}
