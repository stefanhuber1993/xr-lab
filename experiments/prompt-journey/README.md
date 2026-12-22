# 227 milliseconds

Someone at SURF in Amsterdam asks AI why the sky is blue. The first word of the
answer takes 227 ms. You travel along with the question and see how that one
word is made, because that is all a language model does: predict the next piece
of text, again and again. About 8 minutes, captions in Dutch and English.

1. **The trip:** a 680 m tall giant over Amsterdam Science Park, into the AMS17 tower.
2. **The software:** five stops in Willma (SURF's AI hub), with simplified code
   and what your message looks like at each stop.
3. **The hardware:** a life-size server, one GPU, 96 GB of memory.
4. **The model:** tokens, a space of meaning, attention, experts (MLP), 36 layers.
5. **The chip:** 188 cores, down to one matrix multiplication.
6. **The word:** odds for every next word, and one gets picked.
7. **All together:** the KV cache, and how one GPU serves many people at once.

Live: https://stefanhuber1993.github.io/xr-lab/prompt-journey/

**How to interact:** pinch the pulsing amber light and pull it along the dots
(hands or controllers, also from a distance). Pinch anywhere else to move the
model; pinch with both hands to turn and scale it. If you do nothing, the story
continues by itself.

## What is real and what is illustration

- **Real:** building shapes, water, roads and trees (open geodata); the 227.2 ms
  and 31.9 ms timings, 3.5 million requests and hardware (Willma paper, SURF);
  8 GPUs with 96 GB; 36 model layers; 188 cores and 752 tensor units; every sum
  on the matrix board is really calculated.
- **Illustration:** the fibre route, tower interior and chosen floor, room
  layout, server and card details, chip floor plan, matrix values, word odds,
  token numbers, attention percentages, the guesses per layer, places in the
  meaning space, the other users' questions, page counts per conversation, and
  how the time is divided within the software and within the GPU part.
- **Simplified:** the code is not Willma's source, only its logic as described
  in the paper. The meaning space has 3 directions instead of 2880.
- **Counted:** the 40 versus 10 computations in the KV-cache scene are simply the
  number of tokens processed for five words, with and without the cache.

Data: [3DBAG](https://3dbag.nl) by tudelft3d and 3DGI (CC BY 4.0); BGT via PDOK (Kadaster).
