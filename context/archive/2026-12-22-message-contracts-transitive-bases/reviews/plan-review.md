# Plan review: message-contracts-transitive-bases

Verdict: approved.

- MassTransit publishes a message to every type it derives from, so a type in between changes nothing for the consumers of the interface.
