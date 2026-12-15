import { bindRoute } from '../../server.mjs'

const route = bindRoute('/api/stripe/webhook')

export default route
export { route as POST }
