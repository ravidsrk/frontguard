const spokes = Array.from({ length: 12 }, (_, i) => i * 15);

export default function Home() {
  return (
    <div className="wrap">
      <section className="hero">
        <div>
          <h1>Your bike back by Friday</h1>
          <p>Bring it in from Monday to Wednesday. We look at it with you, tell you the price, and fix it in our own workshop.</p>
          <a href="/pricing" className="button">See prices</a>
        </div>
        <svg className="wheel" viewBox="0 0 200 200" aria-hidden="true">
          <circle cx="100" cy="100" r="92" strokeWidth="9" />
          <circle cx="100" cy="100" r="83" strokeWidth="2" />
          <circle cx="100" cy="100" r="9" strokeWidth="5" />
          {spokes.map((angle) => (
            <path key={angle} d="M17 100H183" strokeWidth="1" transform={`rotate(${angle} 100 100)`} />
          ))}
        </svg>
      </section>
      <section className="steps">
        <div>
          <h2>Bring it in</h2>
          <p>No appointment. It takes ten minutes to go over the bike together.</p>
        </div>
        <div>
          <h2>Know the price</h2>
          <p>You get one before we start. If we find more, we call you first.</p>
        </div>
        <div>
          <h2>Ride home</h2>
          <p>We send a message when it is ready. The repair is good for six months.</p>
        </div>
      </section>
    </div>
  );
}
