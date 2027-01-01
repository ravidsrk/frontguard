// GitHub sets CI for every command, and Frontguard is stricter then: it saves nothing and needs a remote.
// A test about that sets CI itself. All others have to give the same answer on every computer.
delete process.env.CI;
