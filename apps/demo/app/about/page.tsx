const team = [
  { name: 'Noor', what: 'Builds and straightens wheels. Knows why yours ticks.' },
  { name: 'Emil', what: 'Brakes and gears, on anything from a racer to a cargo bike.' },
  { name: 'Ines', what: 'At the counter. Looks at your bike with you and gives you the price.' },
];

export default function About() {
  return (
    <div className="wrap">
      <div className="head">
        <h1>Three people and a lot of spanners</h1>
        <p className="soft">The workshop is behind the counter, so you can see who works on your bike.</p>
      </div>
      <ul className="team">
        {team.map(({ name, what }) => (
          <li key={name}>
            <h2>{name}</h2>
            <p>{what}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}
